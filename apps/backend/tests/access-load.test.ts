import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { ALL_ACCESS, builtInAccess, parseAccess, type AccessKey } from '@recycle-erp/shared';
import { resetDb, getTestDb } from './helpers/db';
import { api } from './helpers/app';
import { loginAs, ALEX, EBAY, MARCUS, PRIYA, SOFIA } from './helpers/auth';
import { loadBridgeUser } from '../src/mcp/bridge';
import { can, canRead, requireAccess } from '../src/lib/access';
import type { OAuthCtx, User } from '../src/types';

// resetDb ends the old client, so each test takes the new one.
let sql = getTestDb();
type MeUser = {
  id: string; role: string; roleId: string; roleName: string;
  access: AccessKey[]; viewAccess: AccessKey[]; ebayAccess: boolean;
};

const userRow = async (email: string) => (await sql<{
  id: string; role: string; role_id: string; ebay_access: boolean;
}[]>`SELECT id, role, role_id, ebay_access FROM users WHERE email = ${email}`)[0]!;
const roleIdOf = async (email: string) => (await userRow(email)).role_id;
const roleOf = async (email: string) => (await userRow(email)).role;
const extrasOf = async (email: string) => (await sql<{ access: string }[]>`
  SELECT access FROM member_access WHERE user_id = (SELECT id FROM users WHERE email = ${email})
  ORDER BY access`).map((r) => r.access);
const addExtra = (email: string, access: string) => sql`
  INSERT INTO member_access (user_id, access) SELECT id, ${access} FROM users WHERE email = ${email}`;
async function meAs(email: string): Promise<MeUser> {
  const { token } = await loginAs(email);
  const r = await api<{ user: MeUser }>('GET', '/api/me', { token });
  expect(r.status).toBe(200);
  return r.body.user;
}

// The member update of the release before this one, as it runs on the instance
// still draining or after a rollback: it knows role and ebay_access only.
const oldUpdate = (email: string, role: string | null, ebayAccess: boolean | null) => sql`
  UPDATE users SET
    name        = COALESCE(${null}, name),
    role        = COALESCE(${role}, role),
    ebay_access = COALESCE(${role}, role) = 'purchaser'
                  AND COALESCE(${ebayAccess}, ebay_access)
  WHERE email = ${email}`;

beforeEach(async () => { await resetDb(); sql = getTestDb(); });

describe('migration 0305', () => {
  it('starts the built-in roles on the registry\'s sets', async () => {
    const roles = await sql`SELECT id, name, built_in FROM roles ORDER BY id`;
    expect(roles.map((r) => ({ ...r }))).toEqual([
      { id: 'ebay', name: 'eBay operator', built_in: true },
      { id: 'manager', name: 'Manager', built_in: true },
      { id: 'purchaser', name: 'Purchaser', built_in: true },
    ]);
    const setOf = async (id: string) => parseAccess(
      (await sql<{ access: string }[]>`SELECT access FROM role_access WHERE role_id = ${id}`).map((r) => r.access));
    expect(await setOf('purchaser')).toEqual(builtInAccess('purchaser'));
    expect(await setOf('ebay')).toEqual(builtInAccess('ebay'));
    expect(await setOf('manager')).toEqual([]);
  });

  it('gives existing members their role, and the eBay desk only to purchasers who had it', async () => {
    await sql.unsafe(`
      DROP TRIGGER users_role_sync ON users;
      DROP TRIGGER users_extras_sync ON users;
      ALTER TABLE users DROP COLUMN role_id;
      DROP TABLE member_access, role_access, access_events, roles;`);
    // A flag left on a manager means nothing and must not become an extra.
    await sql`UPDATE users SET ebay_access = TRUE WHERE email IN (${MARCUS}, ${ALEX})`;
    const file = readFileSync(new URL('../migrations/0305_access_roles.sql', import.meta.url), 'utf8');
    await sql.begin(async (tx) => { await tx.unsafe(file); });
    expect(await sql`SELECT 1 FROM users WHERE role_id <> role`).toHaveLength(0);
    expect(await extrasOf(MARCUS)).toEqual(['ebay.view']);
    expect(await sql`SELECT 1 FROM member_access`).toHaveLength(1);
    // Cleared, or a later change to purchaser by an older build would carry it over.
    expect((await userRow(ALEX)).ebay_access).toBe(false);
    expect((await userRow(MARCUS)).ebay_access).toBe(true);
  });
});

describe('writes by an older build', () => {
  it('a role changed by an older build takes role_id with it', async () => {
    await sql`UPDATE users SET role = 'purchaser' WHERE email = ${SOFIA}`;
    expect(await roleIdOf(SOFIA)).toBe('purchaser');
    expect((await meAs(SOFIA)).access).toEqual(builtInAccess('purchaser'));
  });

  it('a custom role is never a manager to the old checks', async () => {
    await sql`INSERT INTO roles (id, name) VALUES ('r1', 'Accountant')`;
    await sql`UPDATE users SET role_id = 'r1' WHERE email = ${SOFIA}`;
    expect(await roleOf(SOFIA)).toBe('purchaser');
    // Not even when the same write names 'manager'.
    await sql`UPDATE users SET role = 'manager', role_id = 'r1' WHERE email = ${PRIYA}`;
    expect(await userRow(PRIYA)).toMatchObject({ role: 'purchaser', role_id: 'r1' });
  });

  it('an edit that leaves the role alone keeps a custom role; a real change replaces it', async () => {
    await sql`INSERT INTO roles (id, name) VALUES ('r1', 'Accountant')`;
    await sql`UPDATE users SET role_id = 'r1' WHERE email = ${MARCUS}`;
    await addExtra(MARCUS, 'payments.view');
    await oldUpdate(MARCUS, null, null);
    expect(await roleIdOf(MARCUS)).toBe('r1');
    expect(await extrasOf(MARCUS)).toEqual(['payments.view']);
    await oldUpdate(MARCUS, 'manager', null);
    expect(await userRow(MARCUS)).toMatchObject({ role: 'manager', role_id: 'manager' });
    expect(await extrasOf(MARCUS)).toEqual([]);
  });

  it('an insert that names only a role gets its role_id, and its eBay desk', async () => {
    await sql`INSERT INTO users (email, name, initials, role, ebay_access, password_hash)
              VALUES ('old@x.io', 'Old', 'O', 'purchaser', TRUE, 'x'), ('adm@x.io', 'Adm', 'A', 'manager', FALSE, 'x')`;
    expect(await roleIdOf('old@x.io')).toBe('purchaser');
    expect(await extrasOf('old@x.io')).toEqual(['ebay.view']);
    expect(await roleIdOf('adm@x.io')).toBe('manager');
    // The seed's upsert, changing the role of someone who exists.
    await sql`INSERT INTO users (email, name, initials, role, password_hash) VALUES ('adm@x.io', 'Adm', 'A', 'ebay', 'x')
              ON CONFLICT (email) DO UPDATE SET role = EXCLUDED.role`;
    expect(await userRow('adm@x.io')).toMatchObject({ role: 'ebay', role_id: 'ebay' });
  });

  it('the eBay flag given or taken away by an older build moves the extra with it', async () => {
    await addExtra(MARCUS, 'payments.view');
    await oldUpdate(MARCUS, null, true);
    expect(await extrasOf(MARCUS)).toEqual(['ebay.view', 'payments.view']);
    expect((await meAs(MARCUS)).ebayAccess).toBe(true);
    await oldUpdate(MARCUS, null, null);
    expect(await extrasOf(MARCUS)).toEqual(['ebay.view', 'payments.view']);
    await oldUpdate(MARCUS, 'purchaser', false);
    expect(await extrasOf(MARCUS)).toEqual(['payments.view']);
  });

  it('leaving a role and coming back brings no extras back', async () => {
    await oldUpdate(MARCUS, null, true);
    await addExtra(MARCUS, 'payments.view');
    await oldUpdate(MARCUS, 'manager', null);
    await oldUpdate(MARCUS, 'purchaser', null);
    expect(await extrasOf(MARCUS)).toEqual([]);
    // A move between two roles of the purchaser type, which no old check sees.
    await oldUpdate(MARCUS, null, true);
    await sql`INSERT INTO roles (id, name) VALUES ('r1', 'Accountant')`;
    await sql`UPDATE users SET role_id = 'r1' WHERE email = ${MARCUS}`;
    expect(await extrasOf(MARCUS)).toEqual([]);
    expect((await userRow(MARCUS)).ebay_access).toBe(false);
  });

  it('changing to purchaser with the eBay desk in one write keeps the desk', async () => {
    await oldUpdate(EBAY, 'purchaser', true);
    expect(await extrasOf(EBAY)).toEqual(['ebay.view']);
  });
});

describe('the access a request carries', () => {
  it('GET /api/me carries the role set plus extras, unknown keys dropped', async () => {
    await addExtra(MARCUS, 'ebay.view');
    await addExtra(MARCUS, 'future.thing');
    await sql`INSERT INTO role_access (role_id, access) VALUES ('purchaser', 'future.other')`;
    const me = await meAs(MARCUS);
    expect(me.access).toEqual(parseAccess([...builtInAccess('purchaser'), 'ebay.view']));
    expect(me.viewAccess).toEqual(me.access);
    expect(me.roleId).toBe('purchaser');
    expect(me.roleName).toBe('Purchaser');
    expect(me.ebayAccess).toBe(true);
  });

  it('a stored key only Managers may hold grants nobody else', async () => {
    for (const k of ['fleet.control', 'access.manage', 'rmb.view']) await addExtra(MARCUS, k);
    await sql`INSERT INTO role_access (role_id, access) VALUES ('purchaser', 'settings.manage')`;
    const me = await meAs(MARCUS);
    expect(me.access).toEqual(parseAccess([...builtInAccess('purchaser'), 'rmb.view']));
    expect(me.viewAccess).toEqual(me.access);
  });

  it('a manager holds every access, whatever is stored', async () => {
    const me = await meAs(ALEX);
    expect(me.access).toEqual([...ALL_ACCESS]);
    expect(me.ebayAccess).toBe(false);
  });

  it('the eBay operator holds its own set, and a custom role with nothing holds nothing', async () => {
    const op = await meAs(EBAY);
    expect(op.access).toEqual(['ebay.view']);
    expect(op.ebayAccess).toBe(false);
    await sql`INSERT INTO roles (id, name) VALUES ('r1', 'Empty')`;
    await sql`UPDATE users SET role_id = 'r1' WHERE email = ${PRIYA}`;
    const me = await meAs(PRIYA);
    expect(me).toMatchObject({ role: 'purchaser', roleId: 'r1', roleName: 'Empty', access: [], viewAccess: [] });
  });

  it('login answers the same access as /api/me', async () => {
    await addExtra(MARCUS, 'payments.view');
    for (const email of [ALEX, MARCUS, EBAY]) {
      const { token, user } = await loginAs(email);
      const me = await api<{ user: MeUser }>('GET', '/api/me', { token });
      expect(user).toEqual(me.body.user);
      expect(me.body.user.access.length).toBeGreaterThan(0);
    }
  });

  it('a connector reads with the access its user holds', async () => {
    await addExtra(MARCUS, 'payments.view');
    const { id } = await userRow(MARCUS);
    const me = await meAs(MARCUS);
    const bridged = await loadBridgeUser(sql, { clientId: 'c', userId: id, scopes: [], jti: 'j' } satisfies OAuthCtx);
    expect(bridged).toEqual(me);
  });

  it('an access taken away is gone on the next request', async () => {
    const { token } = await loginAs(MARCUS);
    await addExtra(MARCUS, 'ebay.view');
    expect((await api('GET', '/api/ebay/listings', { token })).status).toBe(200);
    await sql`DELETE FROM member_access`;
    expect((await api('GET', '/api/ebay/listings', { token })).status).toBe(403);
  });
});

describe('requireAccess', () => {
  const user = { access: ['orders.view'], viewAccess: ['market.view'] } as unknown as User;
  const run = async (method: string, ...keys: AccessKey[]) => {
    let passed = false;
    const c = { req: { method }, var: { user }, json: (body: unknown, status: number) => ({ body, status }) };
    const refused = await requireAccess(...keys)(c as never, async () => { passed = true; });
    return passed ? 'passed' : refused;
  };

  it('reads ask viewAccess, writes ask access, any one key is enough', async () => {
    const no = { body: { error: 'Forbidden' }, status: 403 };
    expect([can(user, 'orders.view'), can(user, 'market.view')]).toEqual([true, false]);
    expect([canRead(user, 'orders.view'), canRead(user, 'market.view')]).toEqual([false, true]);
    for (const m of ['GET', 'HEAD']) {
      expect(await run(m, 'market.view')).toBe('passed');
      expect(await run(m, 'orders.view')).toEqual(no);
    }
    expect(await run('POST', 'orders.view')).toBe('passed');
    expect(await run('POST', 'market.view')).toEqual(no);
    expect(await run('PATCH', 'market.view', 'orders.view')).toBe('passed');
  });
});

describe('the member screen\'s eBay toggle', () => {
  it('writes the extra with who gave it, and keeps ebay_access in step', async () => {
    const { token, user: alex } = await loginAs(ALEX);
    const { id } = await userRow(MARCUS);
    const row = async () => (await sql`SELECT access, granted_by FROM member_access WHERE user_id = ${id}`).map((r) => ({ ...r }));
    await api('PATCH', `/api/members/${id}`, { token, body: { ebayAccess: true } });
    expect(await row()).toEqual([{ access: 'ebay.view', granted_by: alex.id }]);
    expect((await userRow(MARCUS)).ebay_access).toBe(true);

    // Saving the form again as someone else doesn't rewrite who gave it.
    const { token: sofia } = await loginAs(SOFIA);
    await api('PATCH', `/api/members/${id}`, { token: sofia, body: { ebayAccess: true, name: 'Marcus B' } });
    expect(await row()).toEqual([{ access: 'ebay.view', granted_by: alex.id }]);

    await api('PATCH', `/api/members/${id}`, { token, body: { ebayAccess: false } });
    expect(await row()).toEqual([]);
    expect((await userRow(MARCUS)).ebay_access).toBe(false);

    const made = await api<{ id: string }>('POST', '/api/members', {
      token, body: { email: 'p3@recycleservers.io', name: 'P Three', role: 'purchaser', ebayAccess: true },
    });
    expect(made.status).toBe(201);
    expect((await sql`SELECT access, granted_by FROM member_access WHERE user_id = ${made.body.id}`).map((r) => ({ ...r })))
      .toEqual([{ access: 'ebay.view', granted_by: alex.id }]);
  });

  it('an extra whose flag went missing can still be taken away', async () => {
    const { token } = await loginAs(ALEX);
    const { id } = await userRow(MARCUS);
    await addExtra(MARCUS, 'ebay.view');
    await api('PATCH', `/api/members/${id}`, { token, body: { ebayAccess: false } });
    expect(await extrasOf(MARCUS)).toEqual([]);
  });
});
