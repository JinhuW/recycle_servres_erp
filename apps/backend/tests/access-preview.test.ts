import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { ALL_ACCESS, builtInAccess, effectiveRole, type AccessKey } from '@recycle-erp/shared';
import { forgetGateMode } from '../src/lib/accessGate';
import { bridgeGet, loadBridgeUser } from '../src/mcp/bridge';
import { createOAuthClient } from '../src/oauth/clients';
import type { Role } from '../src/types';
import { api, testEnv } from './helpers/app';
import { ALEX, loginAs, MARCUS } from './helpers/auth';
import { getTestDb, resetDb } from './helpers/db';

type MeUser = {
  id: string; role: Role; access: AccessKey[]; viewAccess: AccessKey[];
  preview: { id: string; name: string } | null; preferences: Record<string, unknown>;
};

async function setMode(mode: 'log' | 'enforce'): Promise<void> {
  const sql = getTestDb();
  await sql`
    INSERT INTO workspace_settings (key, value) VALUES ('access_gate', ${sql.json(mode)})
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
  forgetGateMode();
}

async function addRole(id: string, name: string, access: string[]): Promise<void> {
  const sql = getTestDb();
  await sql`INSERT INTO roles (id, name) VALUES (${id}, ${name})`;
  await sql`INSERT INTO role_access (role_id, access) SELECT ${id}, unnest(${access}::text[])`;
}

const savePreview = (token: string, previewRole: string | null) =>
  api<{ user: MeUser }>('PATCH', '/api/me/preferences', { token, body: { 'tweaks.previewRole': previewRole } });
async function preview(token: string, role: string | null): Promise<void> {
  expect((await savePreview(token, role)).status).toBe(200);
}
async function meOf(token: string): Promise<MeUser> {
  const r = await api<{ user: MeUser }>('GET', '/api/me', { token });
  expect(r.status).toBe(200);
  return r.body.user;
}
const statusOf = async (token: string, path: string) => (await api('GET', path, { token })).status;

describe('a manager previewing a role', () => {
  let alex = '';
  beforeEach(async () => {
    await resetDb();
    await setMode('enforce');
    await addRole('acc', 'Accountant', ['payments.view']);
    await addRole('none', 'Nothing', []);
    alex = (await loginAs(ALEX)).token;
  });
  afterAll(() => forgetGateMode());

  it('reads what the role reads, and still holds everything', async () => {
    await preview(alex, 'acc');
    expect(await statusOf(alex, '/api/bank-transactions')).toBe(200);
    expect(await statusOf(alex, '/api/sell-orders')).toBe(403);
    expect(await meOf(alex)).toMatchObject({
      role: 'manager', access: [...ALL_ACCESS], viewAccess: ['payments.view'],
      preview: { id: 'acc', name: 'Accountant' },
    });
  });

  it('follows the role while the gate only logs, where a read asks for its access', async () => {
    await setMode('log');
    await preview(alex, 'acc');
    expect(await statusOf(alex, '/api/bank-transactions')).toBe(200);
    for (const p of ['/api/sell-orders', '/api/activity', '/api/roles']) {
      expect([p, await statusOf(alex, p)]).toEqual([p, 403]);
    }
  });

  it('writes with their own access', async () => {
    await preview(alex, 'acc');
    const made = await api('POST', '/api/roles', { token: alex, body: { name: 'Clerk', access: ['market.view'] } });
    expect(made.status).toBe(201);
  });

  it('can always leave, even a role that opens nothing', async () => {
    await preview(alex, 'none');
    expect((await meOf(alex)).viewAccess).toEqual([]);
    for (const p of ['/api/home', '/api/lookups', '/api/workspace', '/api/warehouses', '/api/notifications', '/api/members/names']) {
      expect([p, await statusOf(alex, p)]).toEqual([p, 200]);
    }
    // The list the picker offers is not part of leaving.
    expect(await statusOf(alex, '/api/roles')).toBe(403);
    const left = await savePreview(alex, null);
    expect(left.status).toBe(200);
    expect(left.body.user).toMatchObject({ preview: null, viewAccess: [...ALL_ACCESS] });
    expect(await meOf(alex)).toMatchObject({ preview: null, viewAccess: [...ALL_ACCESS] });
    expect(await statusOf(alex, '/api/roles')).toBe(200);
  });

  it('the save that starts a preview already answers as it', async () => {
    const r = await savePreview(alex, 'acc');
    expect(r.body.user).toMatchObject({
      access: [...ALL_ACCESS], viewAccess: ['payments.view'], preview: { id: 'acc', name: 'Accountant' },
    });
    // An unrelated save leaves the preview as it is.
    const other = await api<{ user: MeUser }>('PATCH', '/api/me/preferences', { token: alex, body: { 'tweaks.density': 'compact' } });
    expect(other.body.user.preview).toEqual({ id: 'acc', name: 'Accountant' });
  });

  it('signing in answers with the preview, as /api/me does', async () => {
    await preview(alex, 'acc');
    const { token, user } = await loginAs(ALEX);
    expect(user).toEqual(await meOf(token));
    expect(user).toMatchObject({ preview: { id: 'acc' }, viewAccess: ['payments.view'] });
  });

  it('follows the role as it is edited, and drops keys a role cannot hold', async () => {
    await preview(alex, 'acc');
    const sql = getTestDb();
    await sql`INSERT INTO role_access (role_id, access) VALUES ('acc', 'sellorders.view'), ('acc', 'access.manage'), ('acc', 'future.view')`;
    expect((await meOf(alex)).viewAccess).toEqual(['sellorders.view', 'payments.view']);
    expect(await statusOf(alex, '/api/sell-orders')).toBe(200);
  });

  it('a role that is gone, or Manager itself, is no preview', async () => {
    const off = { preview: null, viewAccess: [...ALL_ACCESS] };
    await preview(alex, 'acc');
    await getTestDb()`DELETE FROM roles WHERE id = 'acc'`;
    expect(await meOf(alex)).toMatchObject(off);
    expect(await statusOf(alex, '/api/sell-orders')).toBe(200);
    await preview(alex, 'manager');
    expect(await meOf(alex)).toMatchObject(off);
    // A value no validator would have let in.
    await getTestDb()`UPDATE users SET preferences = '{"tweaks.previewRole":{"id":"none"}}' WHERE email = ${ALEX}`;
    expect(await meOf(alex)).toMatchObject(off);
  });

  it('the built-in roles show their own sets, without anyone\'s extras', async () => {
    await getTestDb()`INSERT INTO member_access (user_id, access)
      SELECT id, 'payments.view' FROM users WHERE email IN (${MARCUS}, ${ALEX})`;
    for (const role of ['purchaser', 'ebay'] as const) {
      await preview(alex, role);
      const me = await meOf(alex);
      expect(me.viewAccess).toEqual(builtInAccess(role));
      expect(effectiveRole(me)).toBe(role);
    }
    await preview(alex, 'acc');
    expect(effectiveRole(await meOf(alex))).toBe('purchaser');
    await preview(alex, null);
    expect(effectiveRole(await meOf(alex))).toBe('manager');
  });

  it('a purchaser who sets it is unaffected', async () => {
    const { token } = await loginAs(MARCUS);
    const before = await meOf(token);
    await preview(token, 'acc');
    expect(await meOf(token)).toEqual({ ...before, preferences: { ...before.preferences, 'tweaks.previewRole': 'acc' } });
    expect(await statusOf(token, '/api/bank-transactions')).toBe(403);
    expect(await statusOf(token, '/api/orders')).toBe(200);
  });

  it('a connector reads as the manager, not as the preview', async () => {
    await preview(alex, 'none');
    const { id } = await meOf(alex);
    const user = await loadBridgeUser(getTestDb(), { clientId: 'c', userId: id, scopes: [], jti: 'j' });
    expect(user).toMatchObject({ preview: null, viewAccess: [...ALL_ACCESS] });
    expect(await bridgeGet(testEnv, user, '/api/sell-orders')).toHaveProperty('items');
    expect((await bridgeGet(testEnv, user, '/api/dashboard')).role).toBe('manager');
  });
});

describe('connecting an app while previewing', () => {
  afterAll(() => forgetGateMode());

  it('is judged by the manager, whatever the preview', async () => {
    await resetDb();
    const { token } = await loginAs(ALEX);
    const client = await createOAuthClient(getTestDb(), {
      name: 'preview-consent', redirectUris: ['https://example.com/cb'],
      grantTypes: ['authorization_code'], scopes: ['market:read'], createdBy: null,
    });
    await setMode('enforce');
    await preview(token, 'ebay');
    const parked = await api('GET', `/oauth/authorize?response_type=code&client_id=${client.clientId}&redirect_uri=https://example.com/cb&code_challenge=ch&code_challenge_method=S256&scope=market:read&state=s1`, { token });
    const req = new URLSearchParams(parked.headers.get('location')!.split('?')[1]).get('req')!;
    const shown = await api<{ scopes: string[] }>('GET', `/oauth/authorize/pending/${req}`, { token });
    expect([shown.status, shown.body.scopes]).toEqual([200, ['market:read']]);
    // Nothing else the eBay desk may not read opens with it.
    expect(await statusOf(token, '/api/home')).toBe(403);
  });
});

describe('the preference before this one', () => {
  beforeEach(async () => { await resetDb(); });

  it('is accepted from a tab still open on the old bundle, and ignored', async () => {
    const { token } = await loginAs(ALEX);
    const r = await api<{ user: MeUser }>('PATCH', '/api/me/preferences', {
      token, body: { 'tweaks.rolePreview': 'as_purchaser', 'tweaks.density': 'compact' },
    });
    expect(r.status).toBe(200);
    expect(r.body.user.preferences).toEqual({ 'tweaks.density': 'compact' });
    // Left behind by the instance still draining.
    await getTestDb()`UPDATE users SET preferences = '{"tweaks.rolePreview":"as_purchaser"}' WHERE email = ${ALEX}`;
    expect(await meOf(token)).toMatchObject({ preview: null, viewAccess: [...ALL_ACCESS] });
  });

  it('is rewritten by the migration', async () => {
    const sql = getTestDb();
    const set = (email: string, prefs: Record<string, string>) =>
      sql`UPDATE users SET preferences = ${sql.json(prefs)} WHERE email = ${email}`;
    await set(ALEX, { 'tweaks.rolePreview': 'as_purchaser', 'tweaks.density': 'compact' });
    await set(MARCUS, { 'tweaks.rolePreview': 'actual', 'orders.view': 'board' });
    await sql.unsafe(`
      DROP TRIGGER users_role_sync ON users;
      DROP TRIGGER users_extras_sync ON users;
      ALTER TABLE users DROP COLUMN role_id;
      DROP TABLE member_access, role_access, access_events, roles;`);
    const file = readFileSync(new URL('../migrations/0305_access_roles.sql', import.meta.url), 'utf8');
    await sql.begin(async (tx) => { await tx.unsafe(file); });
    const prefsOf = async (email: string) =>
      (await sql<{ preferences: unknown }[]>`SELECT preferences FROM users WHERE email = ${email}`)[0]!.preferences;
    expect(await prefsOf(ALEX)).toEqual({ 'tweaks.density': 'compact', 'tweaks.previewRole': 'purchaser' });
    expect(await prefsOf(MARCUS)).toEqual({ 'orders.view': 'board' });
  });
});
