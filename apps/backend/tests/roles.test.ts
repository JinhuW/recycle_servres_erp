import { beforeEach, describe, expect, it } from 'vitest';
import { ALL_ACCESS, GRANTABLE_ACCESS, builtInAccess, type AccessEvent, type AccessKey } from '@recycle-erp/shared';
import { getTestDb, resetDb } from './helpers/db';
import { api, testEnv, type ApiResult } from './helpers/app';
import { ALEX, EBAY, loginAs, MARCUS, PRIYA, SOFIA, type LoginResult } from './helpers/auth';
import { forgetGateMode, gateMode } from '../src/lib/accessGate';
import { createOAuthClient } from '../src/oauth/clients';
import {
  generateSigningKey, issueRefreshToken, restrictScopes, rotateRefreshToken, signAccessToken,
} from '../src/oauth/tokens';
import { sha256hex } from '../src/auth';
import { challengeS256, generateVerifier } from '../src/oauth/pkce';
import type { OAuthScope } from '../src/types';

type RoleRow = {
  id: string; name: string; builtIn: boolean; locked: boolean; access: AccessKey[]; members: { id: string; name: string }[];
};
type MemberAccess = {
  roleId: string; roleAccess: AccessKey[];
  extras: { access: AccessKey; grantedBy: { id: string; name: string } | null; grantedAt: string }[];
  history: AccessEvent[];
};
type Refusal = { error: string; code?: string };

let sql = getTestDb();
let alex: LoginResult;

const idOf = async (email: string) => (await sql<{ id: string }[]>`SELECT id FROM users WHERE email = ${email}`)[0]!.id;
const userRow = async (email: string) => ({ ...(await sql<{
  role: string; role_id: string; ebay_access: boolean; active: boolean; cv: number; name: string;
}[]>`SELECT role, role_id, ebay_access, active, credential_version AS cv, name FROM users WHERE email = ${email}`)[0]! });
const extrasOf = async (email: string) => (await sql<{ access: string }[]>`
  SELECT access FROM member_access WHERE user_id = ${await idOf(email)} ORDER BY access`).map((r) => r.access);
const events = async () => (await sql`
  SELECT kind, actor_id, role_id, role_name, role_name_before, user_id, before, after
  FROM access_events ORDER BY created_at`).map((r) => ({ ...r }));
async function setMode(mode: 'log' | 'enforce'): Promise<void> {
  await sql`INSERT INTO workspace_settings (key, value) VALUES ('access_gate', ${sql.json(mode)})
            ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
  forgetGateMode();
}
const as = <T = Refusal>(who: LoginResult, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown) =>
  api<T>(method, path, { token: who.token, body });
const manage = <T = Refusal>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown) =>
  as<T>(alex, method, path, body);
async function makeRole(name: string, access: AccessKey[]): Promise<string> {
  const r = await manage<{ id: string }>('POST', '/api/roles', { name, access });
  expect(r.status).toBe(201);
  return r.body.id;
}
const assign = async (email: string, roleId: string) =>
  manage('PATCH', `/api/members/${await idOf(email)}`, { roleId });
const setExtras = async (email: string, extras: unknown) =>
  manage('PUT', `/api/members/${await idOf(email)}/access`, { extras });
const roles = async () => (await manage<{ mode: string; roles: RoleRow[] }>('GET', '/api/roles')).body;

// What a browser does with the 401 a bumped credential version answers.
async function refreshed(who: LoginResult): Promise<LoginResult> {
  const r = await api('POST', '/api/auth/refresh', { cookies: { rt: who.cookies.rt! } });
  expect(r.status).toBe(200);
  return { ...who, token: r.setCookies.at!, cookies: r.setCookies };
}

type Conn = Awaited<ReturnType<typeof sql.reserve>>;

// Until `n` of this database's connections stand waiting for a lock. Not asked
// on the holder: a transaction sees pg_stat_activity as it first read it.
async function untilWaiting(n: number): Promise<void> {
  const deadline = Date.now() + 5_000;
  for (;;) {
    const [w] = await sql<{ n: number }[]>`
      SELECT COUNT(*)::int AS n FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    if (w!.n === n) return;
    if (Date.now() > deadline) throw new Error(`${w!.n} of ${n} calls wait for a lock`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

// Runs `during` on a connection holding whatever `take` locked.
async function holding<T>(take: (h: Conn) => Promise<unknown>, during: (h: Conn) => Promise<T>): Promise<T> {
  const holder = await sql.reserve();
  try {
    await holder`BEGIN`;
    await take(holder);
    return await during(holder);
  } finally {
    await holder`ROLLBACK`;
    holder.release();
  }
}

// Starts the calls while the advisory lock is held, so they meet at it, then
// lets go of it. `meanwhile` happens while they wait.
async function allAtOnce(
  calls: (() => Promise<ApiResult<Refusal>>)[], meanwhile: () => Promise<unknown> = async () => {},
): Promise<ApiResult<Refusal>[]> {
  const running = await holding(
    (h) => h`SELECT pg_advisory_xact_lock(hashtext('members:active-managers'))`,
    async () => {
      const started = Promise.all(calls.map((call) => call()));
      await untilWaiting(calls.length);
      await meanwhile();
      return { started };
    },
  );
  return running.started;
}

async function connectorFor(userId: string, scopes: OAuthScope[]) {
  const client = await createOAuthClient(sql, {
    name: 'roles-test', redirectUris: ['https://example.com/cb'],
    grantTypes: ['authorization_code', 'refresh_token'], scopes, createdBy: null, public: true,
  });
  const { raw } = await issueRefreshToken(sql, testEnv, { clientId: client.clientId, userId, scopes });
  return { clientId: client.clientId, rotate: () => rotateRefreshToken(sql, testEnv, raw, client.clientId) };
}

beforeEach(async () => {
  await resetDb();
  sql = getTestDb();
  process.env.__TEST_OAUTH_KEY__ ??= await generateSigningKey();
  await setMode('enforce');
  alex = await loginAs(ALEX);
});

describe('who may manage roles', () => {
  it('only a holder of access.manage, in either mode, reads included', async () => {
    const custom = await makeRole('Everything', [...GRANTABLE_ACCESS]);
    await assign(PRIYA, custom);
    const marcusId = await idOf(MARCUS);
    const calls = [
      ['GET', '/api/roles'], ['POST', '/api/roles'], ['PATCH', `/api/roles/${custom}`], ['DELETE', `/api/roles/${custom}`],
      ['PUT', '/api/roles/mode'], ['GET', `/api/roles/${custom}/history`],
      ['GET', `/api/members/${marcusId}/access`], ['PUT', `/api/members/${marcusId}/access`],
      ['POST', `/api/members/${marcusId}/sign-out`], ['PATCH', `/api/members/${marcusId}`],
      ['GET', '/api/oauth/clients'], ['POST', '/api/oauth/clients'],
    ] as const;
    const callers = [await loginAs(MARCUS), await loginAs(PRIYA), await loginAs(EBAY)];
    for (const mode of ['enforce', 'log'] as const) {
      await setMode(mode);
      for (const who of callers) {
        for (const [method, path] of calls) {
          const r = await as(who, method, path, method === 'GET' ? undefined : { name: 'X', access: [], mode: 'log', extras: [] });
          expect(`${mode} ${who.user.email} ${method} ${path} ${r.status}`)
            .toBe(`${mode} ${who.user.email} ${method} ${path} 403`);
        }
      }
    }
  });
});

describe('roles', () => {
  it('lists the built-in three with their sets, members and the mode', async () => {
    const r = await roles();
    expect(r.mode).toBe('enforce');
    expect(r.roles.map(({ members: _m, ...role }) => role)).toEqual([
      { id: 'manager', name: 'Manager', builtIn: true, locked: true, access: [...ALL_ACCESS] },
      { id: 'purchaser', name: 'Purchaser', builtIn: true, locked: false, access: builtInAccess('purchaser') },
      { id: 'ebay', name: 'eBay operator', builtIn: true, locked: false, access: ['ebay.view'] },
    ]);
    expect(r.roles[2]!.members).toEqual([{ id: await idOf(EBAY), name: (await userRow(EBAY)).name }]);
    // Saved by a later build, or never grantable: not shown as held.
    await sql`INSERT INTO role_access (role_id, access) VALUES ('ebay', 'future.thing'), ('ebay', 'settings.manage')`;
    expect((await roles()).roles[2]!.access).toEqual(['ebay.view']);
  });

  it('creates one, and refuses a taken name, a bad name and a key nobody may be given', async () => {
    const id = await makeRole('  Accountant ', ['payments.view', 'payments.view']);
    expect((await roles()).roles.at(-1)).toEqual({
      id, name: 'Accountant', builtIn: false, locked: false, access: ['payments.view'], members: [],
    });
    expect((await manage('POST', '/api/roles', { name: 'ACCOUNTANT', access: [] })).status).toBe(409);
    expect((await manage('POST', '/api/roles', { name: 'manager', access: [] })).status).toBe(409);
    for (const name of ['', '   ', 'x'.repeat(41), 7, undefined]) {
      expect((await manage('POST', '/api/roles', { name, access: [] })).status).toBe(400);
    }
    for (const access of [['nope.view'], ['payments.view', 'access.manage'], ['settings.manage'], ['fleet.control'], 'payments.view', [1]]) {
      expect((await manage('POST', '/api/roles', { name: 'Other', access })).status).toBe(400);
    }
    expect((await roles()).roles).toHaveLength(4);
    expect(await events()).toHaveLength(1);
    expect((await manage('POST', '/api/roles', { name: 'x'.repeat(40) })).status).toBe(201);
  });

  it('edits a name and a set, keeping a key only a later build knows', async () => {
    const id = await makeRole('Accountant', ['payments.view']);
    await makeRole('Clerk', []);
    await sql`INSERT INTO role_access (role_id, access) VALUES (${id}, 'future.thing')`;
    expect((await manage('PATCH', `/api/roles/${id}`, { name: 'Books', access: ['rmb.view'] })).status).toBe(200);
    expect((await roles()).roles.find((r) => r.id === id)).toMatchObject({ name: 'Books', access: ['rmb.view'] });
    expect((await sql`SELECT 1 FROM role_access WHERE role_id = ${id} AND access = 'future.thing'`)).toHaveLength(1);
    // Its own name in another case is not taken; someone else's is.
    expect((await manage('PATCH', `/api/roles/${id}`, { name: 'BOOKS' })).status).toBe(200);
    expect((await manage('PATCH', `/api/roles/${id}`, { name: 'clerk' })).status).toBe(409);
    expect((await manage('PATCH', `/api/roles/${id}`, { access: ['access.manage'] })).status).toBe(400);
    expect((await manage('PATCH', `/api/roles/${id}`, {})).status).toBe(400);
    expect((await manage('PATCH', '/api/roles/nope', { name: 'X' })).status).toBe(404);
    expect((await manage('PATCH', '/api/roles/manager', { access: ['orders.view'] })).status).toBe(400);
    expect((await manage('PATCH', '/api/roles/purchaser', { access: ['orders.view'] })).status).toBe(200);
  });

  it('deletes one nobody holds', async () => {
    const id = await makeRole('Accountant', ['payments.view']);
    await assign(MARCUS, id);
    const inUse = await manage('DELETE', `/api/roles/${id}`);
    expect(inUse.status).toBe(409);
    expect(inUse.body.error).toContain((await userRow(MARCUS)).name);
    // Someone who left still holds it, and is nowhere in the role's own list.
    expect((await manage('PATCH', `/api/members/${await idOf(MARCUS)}`, { active: false })).status).toBe(200);
    expect((await roles()).roles.find((r) => r.id === id)!.members).toEqual([]);
    expect((await manage('DELETE', `/api/roles/${id}`)).body.error).toContain(`${(await userRow(MARCUS)).name} (archived)`);
    expect((await assign(MARCUS, 'purchaser')).status).toBe(200);
    expect((await manage('DELETE', `/api/roles/${id}`)).status).toBe(200);
    expect((await manage('DELETE', `/api/roles/${id}`)).status).toBe(404);
    for (const b of ['manager', 'purchaser', 'ebay']) expect((await manage('DELETE', `/api/roles/${b}`)).status).toBe(400);
  });

  it('an edit changes what its members reach on their next call, with no new sign-in', async () => {
    const id = await makeRole('Accountant', []);
    await assign(MARCUS, id);
    let marcus = await loginAs(MARCUS);
    expect((await as(marcus, 'GET', '/api/bank-transactions')).status).toBe(403);
    await manage('PATCH', `/api/roles/${id}`, { access: ['payments.view', 'market.view'] });
    expect((await as(marcus, 'GET', '/api/bank-transactions')).status).toBe(200);
    await manage('PATCH', `/api/roles/${id}`, { access: ['market.view'] });
    expect((await as(marcus, 'GET', '/api/bank-transactions')).status).toBe(401);
    marcus = await refreshed(marcus);
    expect((await as(marcus, 'GET', '/api/bank-transactions')).status).toBe(403);
    expect((await as(marcus, 'GET', '/api/market')).status).toBe(200);
  });
});

describe('a member\'s role', () => {
  it('a custom role reads as purchaser to the old checks, and shows on the list', async () => {
    const id = await makeRole('Accountant', ['payments.view']);
    expect((await assign(SOFIA, id)).status).toBe(200);
    expect(await userRow(SOFIA)).toMatchObject({ role: 'purchaser', role_id: id });
    expect((await setExtras(SOFIA, ['rmb.view', 'ebay.view'])).status).toBe(200);
    const list = await manage<{ items: Record<string, unknown>[] }>('GET', '/api/members');
    expect(list.body.items.find((m) => m.email === SOFIA)).toMatchObject({
      role: 'purchaser', roleId: id, roleName: 'Accountant', extraCount: 2, ebayAccess: true,
    });
    expect(list.body.items.find((m) => m.email === ALEX)).toMatchObject({ roleId: 'manager', roleName: 'Manager', extraCount: 0 });
    expect((await assign(SOFIA, 'nope')).status).toBe(400);
    expect((await manage('PATCH', `/api/members/${await idOf(SOFIA)}`, { roleId: 7 })).status).toBe(400);
  });

  it('the old { role } moves a member only to a different type; a custom role reads as purchaser and stays', async () => {
    const id = await makeRole('Accountant', ['payments.view']);
    await assign(MARCUS, id);
    await setExtras(MARCUS, ['rmb.view']);
    const path = `/api/members/${await idOf(MARCUS)}`;
    const { cv } = await userRow(MARCUS);
    const before = await events();
    // As the pre-release Members screen saves: it knows only the three types,
    // shows a custom role as Purchaser, and sends that back with the edit.
    expect((await manage('PATCH', path, { phone: '555-0100', role: 'purchaser' })).status).toBe(200);
    expect(await userRow(MARCUS)).toMatchObject({ role: 'purchaser', role_id: id, cv });
    expect(await extrasOf(MARCUS)).toEqual(['rmb.view']);
    expect(await events()).toEqual(before);
    expect((await manage('PATCH', path, { title: 'Books' })).status).toBe(200);
    expect((await userRow(MARCUS)).role_id).toBe(id);
    // A different type is a move, as it always was.
    expect((await manage('PATCH', path, { role: 'ebay' })).status).toBe(200);
    expect(await userRow(MARCUS)).toMatchObject({ role: 'ebay', role_id: 'ebay' });
    expect(await extrasOf(MARCUS)).toEqual([]);
    expect((await manage('PATCH', path, { role: 'purchaser' })).status).toBe(200);
    expect(await userRow(MARCUS)).toMatchObject({ role: 'purchaser', role_id: 'purchaser' });
    // roleId is the one that counts when both are sent.
    expect((await manage('PATCH', path, { role: 'purchaser', roleId: id })).status).toBe(200);
    expect((await userRow(MARCUS)).role_id).toBe(id);
  });

  it('moving clears the extras, unless the same save turns the eBay desk on', async () => {
    const id = await makeRole('Accountant', ['payments.view']);
    await setExtras(MARCUS, ['rmb.view', 'ebay.view']);
    await assign(MARCUS, id);
    expect(await extrasOf(MARCUS)).toEqual([]);
    expect((await userRow(MARCUS)).ebay_access).toBe(false);
    await setExtras(MARCUS, ['rmb.view']);
    await manage('PATCH', `/api/members/${await idOf(MARCUS)}`, { roleId: 'purchaser', ebayAccess: true });
    expect(await extrasOf(MARCUS)).toEqual(['ebay.view']);
    expect((await userRow(MARCUS)).ebay_access).toBe(true);
    expect((await events()).at(-1)).toMatchObject({
      kind: 'member_role', role_name_before: 'Accountant', role_name: 'Purchaser', before: ['rmb.view'], after: ['ebay.view'],
    });
  });

  it('a new member can start on a custom role', async () => {
    const id = await makeRole('Accountant', ['payments.view']);
    const base = { name: 'New One', password: 'a-long-password-1' };
    const made = await manage<{ id: string }>('POST', '/api/members', { ...base, email: 'n1@x.io', roleId: id, ebayAccess: true });
    expect(made.status).toBe(201);
    expect(await userRow('n1@x.io')).toMatchObject({ role: 'purchaser', role_id: id, ebay_access: true });
    expect(await extrasOf('n1@x.io')).toEqual(['ebay.view']);
    expect((await manage('POST', '/api/members', { ...base, email: 'n2@x.io', roleId: 'nope' })).status).toBe(400);
    expect((await manage('POST', '/api/members', { ...base, email: 'n2@x.io' })).status).toBe(400);
    expect((await manage('POST', '/api/members', { ...base, email: 'n2@x.io', roleId: 'manager', ebayAccess: true })).status).toBe(400);
    await setMode('log');
    const refused = await manage('POST', '/api/members', { ...base, email: 'n2@x.io', roleId: id });
    expect([refused.status, refused.body.code]).toEqual([409, 'gate_not_enforced']);
    expect(await sql`SELECT 1 FROM users WHERE email = 'n2@x.io'`).toHaveLength(0);
    expect((await manage('POST', '/api/members', { ...base, email: 'n2@x.io', roleId: 'ebay' })).status).toBe(201);
  });

  it('the last active manager cannot be moved to a custom role, and nothing else in the save lands', async () => {
    const id = await makeRole('Accountant', []);
    expect((await assign(SOFIA, id)).status).toBe(200);
    const before = await events();
    const r = await manage('PATCH', `/api/members/${alex.user.id}`, { roleId: id, name: 'Changed' });
    expect(r.status).toBe(400);
    expect(await userRow(ALEX)).toMatchObject({ role_id: 'manager' });
    expect((await userRow(ALEX)).name).not.toBe('Changed');
    expect(await events()).toEqual(before);
  });

  it('an unknown member is a 404', async () => {
    for (const id of ['00000000-0000-0000-0000-000000000000', 'nope']) {
      expect((await manage('PATCH', `/api/members/${id}`, { roleId: 'ebay' })).status).toBe(404);
      expect((await manage('GET', `/api/members/${id}/access`)).status).toBe(404);
      expect((await manage('PUT', `/api/members/${id}/access`, { extras: [] })).status).toBe(404);
      expect((await manage('POST', `/api/members/${id}/sign-out`)).status).toBe(404);
    }
  });
});

describe('extras', () => {
  it('are saved with who gave them, without the ones the role gives already', async () => {
    const marcusId = await idOf(MARCUS);
    expect((await setExtras(MARCUS, ['payments.view', 'orders.view', 'ebay.view'])).status).toBe(200);
    const read = async () => (await manage<MemberAccess>('GET', `/api/members/${marcusId}/access`)).body;
    const first = await read();
    const giver = { id: alex.user.id, name: (await userRow(ALEX)).name };
    expect(first).toMatchObject({ roleId: 'purchaser', roleAccess: builtInAccess('purchaser') });
    expect(first.extras.map((e) => [e.access, e.grantedBy])).toEqual([['ebay.view', giver], ['payments.view', giver]]);
    expect((await userRow(MARCUS)).ebay_access).toBe(true);
    expect(first.history).toEqual([{
      id: expect.any(String), at: expect.any(String), actor: giver, kind: 'member_extras',
      roleId: 'purchaser', roleName: 'Purchaser', roleNameBefore: null, userId: marcusId,
      before: [], after: ['ebay.view', 'payments.view'],
    }]);

    // Saved again by someone else: what stays keeps its giver.
    const sofia = await loginAs(SOFIA);
    expect((await as(sofia, 'PUT', `/api/members/${marcusId}/access`, { extras: ['payments.view', 'rmb.view'] })).status).toBe(200);
    expect((await read()).extras.map((e) => [e.access, e.grantedBy?.id]))
      .toEqual([['payments.view', alex.user.id], ['rmb.view', sofia.user.id]]);
    expect((await userRow(MARCUS)).ebay_access).toBe(false);
  });

  it('refuses a manager, a key nobody may be given and a body that isn\'t a list', async () => {
    expect((await setExtras(SOFIA, ['payments.view'])).status).toBe(400);
    for (const extras of [['nope.view'], ['access.manage'], 'payments.view', undefined, [null]]) {
      expect((await setExtras(MARCUS, extras)).status).toBe(400);
    }
    expect(await extrasOf(MARCUS)).toEqual([]);
    expect(await events()).toEqual([]);
  });

  it('the eBay desk as an extra never sets the old flag on someone who isn\'t a purchaser there', async () => {
    await manage('PATCH', '/api/roles/ebay', { access: [] });
    expect((await setExtras(EBAY, ['ebay.view'])).status).toBe(200);
    expect(await extrasOf(EBAY)).toEqual(['ebay.view']);
    expect((await userRow(EBAY)).ebay_access).toBe(false);
  });
});

describe('while the gate only logs', () => {
  it('nothing that widens access can be saved', async () => {
    const id = await makeRole('Accountant', ['payments.view']);
    await setMode('log');
    const before = await events();
    const marcusId = await idOf(MARCUS);
    for (const refused of [
      await manage('POST', '/api/roles', { name: 'Clerk', access: [] }),
      await manage('PATCH', `/api/members/${marcusId}`, { roleId: id, name: 'Changed' }),
      await manage('PATCH', '/api/roles/purchaser', { name: 'Buyer', access: ['orders.view'] }),
      await setExtras(MARCUS, ['ebay.view', 'payments.view']),
    ]) {
      expect(refused.status).toBe(409);
      expect(refused.body).toEqual({ error: expect.any(String), code: 'gate_not_enforced' });
    }
    expect(await events()).toEqual(before);
    expect(await extrasOf(MARCUS)).toEqual([]);
    expect((await userRow(MARCUS)).name).not.toBe('Changed');
    expect((await roles()).roles[1]).toMatchObject({ name: 'Purchaser', access: builtInAccess('purchaser') });
    // What works today still does.
    expect((await setExtras(MARCUS, ['ebay.view', 'orders.view'])).status).toBe(200);
    expect((await assign(MARCUS, 'ebay')).status).toBe(200);
    expect((await manage('PATCH', '/api/roles/purchaser', { name: 'Buyer', access: builtInAccess('purchaser') })).status).toBe(200);
    expect((await manage('DELETE', `/api/roles/${id}`)).status).toBe(200);
  });

  it('logging only cannot come back while anything needs refusing', async () => {
    const back = () => manage('PUT', '/api/roles/mode', { mode: 'log' });
    const id = await makeRole('Accountant', ['payments.view']);
    await assign(MARCUS, id);
    expect((await back()).status).toBe(409);
    await assign(MARCUS, 'purchaser');
    await setExtras(MARCUS, ['rmb.view', 'ebay.view']);
    expect((await back()).status).toBe(409);
    await setExtras(MARCUS, ['ebay.view']);
    await manage('PATCH', '/api/roles/ebay', { access: ['ebay.view', 'market.view'] });
    expect((await back()).status).toBe(409);
    expect((await roles()).mode).toBe('enforce');
    await manage('PATCH', '/api/roles/ebay', { access: ['ebay.view'] });
    expect((await events()).some((e) => e.kind === 'mode')).toBe(false);
    expect((await back()).status).toBe(200);
    // The gate in this process follows at once.
    expect(await gateMode(sql)).toBe('log');
    expect((await events()).at(-1)).toMatchObject({ kind: 'mode', actor_id: alex.user.id, before: ['enforce'], after: ['log'] });
    expect((await manage('PUT', '/api/roles/mode', { mode: 'enforce' })).status).toBe(200);
    expect(await gateMode(sql)).toBe('enforce');
    expect((await roles()).mode).toBe('enforce');
    expect((await manage('PUT', '/api/roles/mode', { mode: 'off' })).status).toBe(400);
  });
});

describe('history', () => {
  it('each write leaves one row with who, before and after; one that changes nothing leaves none', async () => {
    const marcusId = await idOf(MARCUS);
    const id = await makeRole('Accountant', ['payments.view']);
    await manage('PATCH', `/api/roles/${id}`, { name: 'Books', access: ['payments.view', 'rmb.view'] });
    await manage('PATCH', `/api/roles/${id}`, { name: 'Books', access: ['rmb.view', 'payments.view'] });
    await assign(MARCUS, id);
    await assign(MARCUS, id);
    await setExtras(MARCUS, ['activity.view']);
    await setExtras(MARCUS, ['activity.view']);
    await assign(MARCUS, 'purchaser');
    await manage('DELETE', `/api/roles/${id}`);
    await manage('PUT', '/api/roles/mode', { mode: 'enforce' });
    await manage('POST', `/api/members/${marcusId}/sign-out`);
    const actor_id = alex.user.id;
    const none = { role_name_before: null, user_id: null };
    expect(await events()).toEqual([
      { ...none, kind: 'role_created', actor_id, role_id: id, role_name: 'Accountant', before: null, after: ['payments.view'] },
      { ...none, kind: 'role_edited', actor_id, role_id: id, role_name: 'Books', role_name_before: 'Accountant',
        before: ['payments.view'], after: ['payments.view', 'rmb.view'] },
      { kind: 'member_role', actor_id, role_id: id, role_name: 'Books', role_name_before: 'Purchaser', user_id: marcusId, before: [], after: [] },
      { ...none, kind: 'member_extras', actor_id, role_id: id, role_name: 'Books', user_id: marcusId, before: [], after: ['activity.view'] },
      { kind: 'member_role', actor_id, role_id: 'purchaser', role_name: 'Purchaser', role_name_before: 'Books',
        user_id: marcusId, before: ['activity.view'], after: [] },
      { ...none, kind: 'role_deleted', actor_id, role_id: id, role_name: 'Books', before: ['payments.view', 'rmb.view'], after: null },
      { ...none, kind: 'signed_out', actor_id, role_id: 'purchaser', role_name: 'Purchaser', user_id: marcusId, before: null, after: null },
    ]);
    const h = await manage<{ items: AccessEvent[] }>('GET', `/api/roles/${id}/history`);
    expect(h.body.items.map((e) => e.kind)).toEqual(['role_deleted', 'role_edited', 'role_created']);
    const m = await manage<MemberAccess>('GET', `/api/members/${marcusId}/access`);
    expect(m.body.history.map((e) => e.kind)).toEqual(['signed_out', 'member_role', 'member_extras', 'member_role']);
  });
});

describe('sign out everywhere', () => {
  it('ends sessions and connectors, and nothing else', async () => {
    const first = await loginAs(MARCUS);
    const second = await loginAs(MARCUS);
    const connector = await connectorFor(first.user.id, ['market:read']);
    const r = await manage<{ sessionsEnded: number }>('POST', `/api/members/${first.user.id}/sign-out`);
    expect([r.status, r.body]).toEqual([200, { sessionsEnded: 2 }]);
    for (const s of [first, second]) {
      expect((await as(s, 'GET', '/api/me')).status).toBe(401);
      expect((await api('POST', '/api/auth/refresh', { cookies: { rt: s.cookies.rt! } })).status).toBe(401);
    }
    expect((await connector.rotate()).ok).toBe(false);
    expect((await userRow(MARCUS)).active).toBe(true);
    const again = await loginAs(MARCUS);
    expect((await as(again, 'GET', '/api/me')).status).toBe(200);
  });

  // The route is stopped half-way, at the first of the member's tokens it has
  // to revoke, while a later one is refreshed.
  it('a refresh that meets it does not slip a new session past', async () => {
    const first = await loginAs(MARCUS);
    const second = await loginAs(MARCUS);
    const marcusId = first.user.id;
    const one = await connectorFor(marcusId, ['market:read']);
    const two = await connectorFor(marcusId, ['market:read']);
    const live = async () => (await sql`
      SELECT 1 FROM refresh_tokens WHERE user_id = ${marcusId} AND revoked_at IS NULL
      UNION ALL SELECT 1 FROM oauth_refresh_tokens WHERE user_id = ${marcusId} AND revoked_at IS NULL`).length;
    expect(await live()).toBe(4);

    const meet = async (at: (h: Conn) => Promise<unknown>, refresh: () => Promise<unknown>, refused: unknown) => {
      const { signOut, refreshing } = await holding(at, async () => {
        const signOut = manage('POST', `/api/members/${marcusId}/sign-out`);
        await untilWaiting(1);
        const refreshing = refresh();
        await Promise.race([refreshing, untilWaiting(2)]);
        return { signOut, refreshing };
      });
      expect((await signOut).status).toBe(200);
      expect(await refreshing).toEqual(refused);
      expect(await live()).toBe(0);
    };
    const firstToken = first.cookies.rt!;
    await meet(
      (h) => h`SELECT 1 FROM refresh_tokens WHERE token_hash = ${sha256hex(firstToken)} FOR UPDATE`,
      async () => (await api('POST', '/api/auth/refresh', { cookies: { rt: second.cookies.rt! } })).status,
      401,
    );
    // The connectors are revoked after the sessions, so they get a turn of
    // their own.
    expect((await one.rotate()).ok).toBe(false);
    expect((await two.rotate()).ok).toBe(false);
    const three = await connectorFor(marcusId, ['market:read']);
    const four = await connectorFor(marcusId, ['market:read']);
    await meet(
      (h) => h`SELECT 1 FROM oauth_refresh_tokens WHERE client_id = ${three.clientId} FOR UPDATE`,
      () => four.rotate(),
      { ok: false, reason: 'reused' },
    );
  });

  it.each([
    ['signed out', 'POST', '/sign-out', undefined],
    ['given a new password', 'PATCH', '', { password: 'a-brand-new-pass-1' }],
    ['deactivated', 'DELETE', '', undefined],
  ] as const)('a connector approved while its owner is %s does not outlive it', async (_what, method, suffix, body) => {
    const marcus = await loginAs(MARCUS);
    const client = await createOAuthClient(sql, {
      name: 'meets', redirectUris: ['https://example.com/cb'], grantTypes: ['authorization_code', 'refresh_token'],
      scopes: ['market:read'], createdBy: alex.user.id, public: true,
    });
    const parked = await as(marcus, 'GET', `/oauth/authorize?response_type=code&client_id=${client.clientId}`
      + `&redirect_uri=https://example.com/cb&code_challenge=${challengeS256(generateVerifier())}&code_challenge_method=S256`);
    const req = new URL(parked.headers.get('location')!, 'http://x').searchParams.get('req')!;

    const { ending, consenting } = await holding(
      (h) => h`SELECT 1 FROM refresh_tokens WHERE user_id = ${marcus.user.id} FOR UPDATE`,
      async () => {
        const ending = manage(method, `/api/members/${marcus.user.id}${suffix}`, body);
        await untilWaiting(1);
        const consenting = as(marcus, 'POST', '/oauth/authorize/consent', { req });
        await untilWaiting(2);
        return { ending, consenting };
      },
    );
    expect((await ending).status).toBe(200);
    expect((await consenting).status).toBe(401);
    expect(await sql`SELECT 1 FROM oauth_authorization_codes WHERE user_id = ${marcus.user.id}`).toHaveLength(0);
  });
});

describe('connectors', () => {
  it('restrictScopes: a manager keeps all, anyone else market:read with market.view', () => {
    const asked = ['market:read', 'market:write', 'sellorder:read', 'erp:sql'];
    expect(restrictScopes(asked, { role: 'manager', access: ALL_ACCESS })).toEqual(asked);
    expect(restrictScopes(asked, { role: 'purchaser', access: ['market.view', 'sellorders.view'] })).toEqual(['market:read']);
    expect(restrictScopes(asked, { role: 'ebay', access: ['market.view'] })).toEqual(['market:read']);
    expect(restrictScopes(asked, { role: 'purchaser', access: ['sellorders.view'] })).toEqual([]);
    expect(restrictScopes(asked, { access: [] })).toEqual([]);
  });

  it('losing an access ends the role\'s connectors; gaining one does not', async () => {
    const id = await makeRole('Buyer', ['market.view', 'orders.view']);
    await assign(MARCUS, id);
    await assign(PRIYA, id);
    // Priya holds it on her own as well, so the role losing it takes nothing from her.
    await sql`INSERT INTO member_access (user_id, access) VALUES (${await idOf(PRIYA)}, 'market.view')`;
    const marcus = await connectorFor(await idOf(MARCUS), ['market:read']);
    const priya = await connectorFor(await idOf(PRIYA), ['market:read']);
    const at = await signAccessToken(testEnv, {
      clientId: marcus.clientId, userId: await idOf(MARCUS), scopes: ['market:read'], credentialVersion: (await userRow(MARCUS)).cv,
    });
    const tools = () => api('POST', '/api/mcp', {
      headers: { authorization: `Bearer ${at}` }, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    });
    const cv = (await userRow(PRIYA)).cv;
    await manage('PATCH', `/api/roles/${id}`, { access: ['market.view', 'orders.view', 'clients.view'] });
    expect((await tools()).status).toBe(200);
    await manage('PATCH', `/api/roles/${id}`, { access: ['orders.view', 'clients.view'] });
    expect((await tools()).status).toBe(401);
    expect((await marcus.rotate()).ok).toBe(false);
    expect((await priya.rotate()).ok).toBe(true);
    expect((await userRow(PRIYA)).cv).toBe(cv);
  });

  it('taking an extra away, or a smaller role, ends them too', async () => {
    await setExtras(MARCUS, ['payments.view']);
    const one = await connectorFor(await idOf(MARCUS), ['market:read']);
    await setExtras(MARCUS, []);
    expect((await one.rotate()).ok).toBe(false);
    const two = await connectorFor(await idOf(MARCUS), ['market:read']);
    await assign(MARCUS, await makeRole('Accountant', ['payments.view']));
    expect((await two.rotate()).ok).toBe(false);
  });

  it('every step reads the live set: authorize, code, refresh and the tool list', async () => {
    const client = await createOAuthClient(sql, {
      name: 'live', redirectUris: ['https://example.com/cb'], grantTypes: ['authorization_code', 'refresh_token'],
      scopes: ['market:read', 'market:write'], createdBy: alex.user.id, public: true,
    });
    const verifier = generateVerifier();
    const authorize = (who: LoginResult) => as(who, 'GET', `/oauth/authorize?response_type=code&client_id=${client.clientId}`
      + `&redirect_uri=https://example.com/cb&code_challenge=${challengeS256(verifier)}&code_challenge_method=S256`);
    const consentedCode = async (who: LoginResult) => {
      const req = new URL((await authorize(who)).headers.get('location')!, 'http://x').searchParams.get('req')!;
      const consent = await as(who, 'POST', '/oauth/authorize/consent', { req });
      return new URL(consent.headers.get('location')!).searchParams.get('code')!;
    };
    const redeem = (code: string) => api<{ scope?: string; error?: string }>('POST', '/oauth/token', {
      form: { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: 'https://example.com/cb', client_id: client.clientId },
    });
    const none = await makeRole('None', []);
    const priya = await loginAs(PRIYA);
    expect((await redeem(await consentedCode(priya))).body.scope).toBe('market:read');

    // Changed under the service's feet, so no revocation stands in for the check.
    const code = await consentedCode(priya);
    const held = await connectorFor(priya.user.id, ['market:read']);
    await sql`UPDATE users SET role_id = ${none} WHERE id = ${priya.user.id}`;
    expect((await redeem(code)).body.error).toBe('invalid_grant');
    expect(await held.rotate()).toMatchObject({ ok: true, scopes: [] });
    expect((await as<{ scopes: unknown[] }>(priya, 'GET', '/api/me/mcp-tools')).body.scopes).toEqual([]);
    expect((await authorize(priya)).headers.get('location')).toContain('error=invalid_scope');

    // A cookie signed while its holder was a manager.
    const sofia = await loginAs(SOFIA);
    await sql`UPDATE users SET role_id = 'purchaser' WHERE id = ${sofia.user.id}`;
    const to = new URL((await authorize(sofia)).headers.get('location')!, 'http://x');
    const [parked] = await sql`SELECT scopes FROM oauth_pending_consent WHERE req = ${to.searchParams.get('req')}`;
    expect(parked!.scopes).toEqual(['market:read']);
    await sql`UPDATE users SET active = FALSE WHERE id = ${sofia.user.id}`;
    expect((await authorize(sofia)).headers.get('location')).toMatch(/^\/login\?next=/);
  });
});

describe('changes that meet', () => {
  it('two managers moving themselves at once leave one', async () => {
    const id = await makeRole('Accountant', []);
    const sofia = await loginAs(SOFIA);
    const out = await allAtOnce([
      () => as(sofia, 'PATCH', `/api/members/${sofia.user.id}`, { roleId: id }),
      () => manage('PATCH', `/api/members/${alex.user.id}`, { roleId: id }),
    ]);
    expect(out.map((r) => r.status).sort()).toEqual([200, 400]);
    expect(await sql`SELECT 1 FROM users WHERE role_id = 'manager' AND active`).toHaveLength(1);
    expect((await events()).filter((e) => e.kind === 'member_role')).toHaveLength(1);
  });

  it('two managers moving each other leave one: the one moved first may no longer write', async () => {
    const id = await makeRole('Accountant', []);
    const sofia = await loginAs(SOFIA);
    const out = await allAtOnce([
      () => manage('PATCH', `/api/members/${sofia.user.id}`, { roleId: id }),
      () => as(sofia, 'PATCH', `/api/members/${alex.user.id}`, { roleId: id }),
    ]);
    expect(out.map((r) => r.status).sort()).toEqual([200, 403]);
    expect(await sql`SELECT 1 FROM users WHERE role_id = 'manager' AND active`).toHaveLength(1);
  });

  it('a manager who stops being one while their write waits has none of it applied', async () => {
    const id = await makeRole('Accountant', ['payments.view']);
    const marcusId = await idOf(MARCUS);
    const before = { events: await events(), roles: await roles(), marcus: await userRow(MARCUS) };
    const sofia = await loginAs(SOFIA);
    const calls: [Parameters<typeof as>[1], string, unknown?][] = [
      ['POST', '/api/roles', { name: 'Clerk', access: [] }],
      ['PATCH', `/api/roles/${id}`, { name: 'Books', access: [] }],
      ['DELETE', `/api/roles/${id}`],
      ['PUT', '/api/roles/mode', { mode: 'log' }],
      ['PUT', `/api/members/${marcusId}/access`, { extras: ['rmb.view'] }],
      ['POST', `/api/members/${marcusId}/sign-out`],
      ['POST', '/api/members', { email: 'n1@x.io', name: 'N', role: 'manager', password: 'a-long-password-1' }],
      ['PATCH', `/api/members/${marcusId}`, { role: 'manager' }],
      ['PATCH', `/api/members/${marcusId}`, { name: 'Changed' }],
      ['DELETE', `/api/members/${marcusId}`],
    ];
    const became = [
      () => sql`UPDATE users SET role_id = 'purchaser' WHERE id = ${sofia.user.id}`,
      () => sql`UPDATE users SET active = FALSE WHERE id = ${sofia.user.id}`,
    ];
    for (const [method, path, body] of calls) {
      for (const change of became) {
        const [r] = await allAtOnce([() => as(sofia, method, path, body)], change);
        await sql`UPDATE users SET role_id = 'manager', active = TRUE WHERE id = ${sofia.user.id}`;
        expect(`${method} ${path} ${r!.status} ${r!.body.error}`).toBe(`${method} ${path} 403 Forbidden`);
      }
    }
    expect(await userRow(MARCUS)).toEqual(before.marcus);
    expect(await events()).toEqual(before.events);
    expect((await roles()).roles).toEqual(before.roles.roles);
    expect(await sql`SELECT 1 FROM users WHERE email = 'n1@x.io'`).toHaveLength(0);
  });

  it.each(['role edit', 'warehouse moved', 'warehouse deleted'])('a %s takes its members in id order', async (what) => {
    const role = await makeRole('Buyer', ['market.view']);
    await sql`INSERT INTO warehouses (id, name, short, region) VALUES
      ('WH-ORD', 'Order', 'ORD', 'X'), ('WH-ORD2', 'Order two', 'OR2', 'X')`;
    const [low, high] = [await idOf(MARCUS), await idOf(PRIYA)].sort();
    // Written in the opposite order, so a plain UPDATE would meet them in it.
    for (const id of [high!, low!]) {
      await sql`UPDATE users SET role_id = ${role}, default_warehouse_id = 'WH-ORD' WHERE id = ${id}`;
    }
    const running = await holding(
      (h) => h`SELECT 1 FROM users WHERE id = ${low!} FOR UPDATE`,
      async (h) => {
        const started = what === 'role edit' ? manage('PATCH', `/api/roles/${role}`, { access: [] })
          : manage('DELETE', `/api/warehouses/WH-ORD${what === 'warehouse moved' ? '?transferTo=WH-ORD2' : ''}`);
        await untilWaiting(1);
        // Free, or the two would each hold what the other waits for.
        expect(await h`SELECT 1 FROM users WHERE id = ${high!} FOR UPDATE NOWAIT`).toHaveLength(1);
        return { started };
      },
    );
    expect((await running.started).status).toBe(200);
  });

  it('a role is deleted or given to someone, never both', async () => {
    const id = await makeRole('Accountant', ['payments.view']);
    const marcusId = await idOf(MARCUS);
    const [gone, given] = await allAtOnce([
      () => manage('DELETE', `/api/roles/${id}`),
      () => manage('PATCH', `/api/members/${marcusId}`, { roleId: id }),
    ]);
    expect([[200, 400], [409, 200]]).toContainEqual([gone!.status, given!.status]);
    expect((await userRow(MARCUS)).role_id).toBe(given!.status === 200 ? id : 'purchaser');
  });

  it('logging only never comes back over a custom role being given', async () => {
    const id = await makeRole('Accountant', ['payments.view']);
    const marcusId = await idOf(MARCUS);
    const [mode, given] = await allAtOnce([
      () => manage('PUT', '/api/roles/mode', { mode: 'log' }),
      () => manage('PATCH', `/api/members/${marcusId}`, { roleId: id }),
    ]);
    expect([mode!.status, given!.status].sort()).toEqual([200, 409]);
    forgetGateMode();
    expect(await gateMode(sql)).toBe(mode!.status === 200 ? 'log' : 'enforce');
  });

  it('every other access write waits for the same lock', async () => {
    const id = await makeRole('Accountant', []);
    const marcusId = await idOf(MARCUS);
    for (const call of [
      () => manage('POST', '/api/roles', { name: 'Clerk', access: [] }),
      () => manage('PATCH', `/api/roles/${id}`, { access: ['rmb.view'] }),
      () => setExtras(MARCUS, ['rmb.view']),
      () => manage('POST', '/api/members', { email: 'n1@x.io', name: 'N', roleId: id }),
      () => manage('POST', `/api/members/${marcusId}/sign-out`),
    ]) expect((await allAtOnce([call]))[0]!.status).toBeLessThan(300);
  });
});
