import { describe, it, expect, beforeEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resetDb, getTestDb, TEST_DATABASE_URL } from './helpers/db';

const backend = join(dirname(fileURLToPath(import.meta.url)), '..');
const tsx = join(backend, 'node_modules', '.bin', 'tsx');
const script = join(backend, 'scripts', 'seed-access-test-users.mjs');

function run(databaseUrl: string, ...args: string[]) {
  return runIn('development', databaseUrl, ...args);
}

function runIn(nodeEnv: string, databaseUrl: string, ...args: string[]) {
  return spawnSync(tsx, [script, ...args], {
    encoding: 'utf8',
    env: { ...process.env, DATABASE_URL: databaseUrl, ALLOW_DESTRUCTIVE_SEED: '', NODE_ENV: nodeEnv },
    timeout: 60_000,
  });
}

async function state() {
  const db = getTestDb();
  const users = await db<{ email: string; role: string; roleName: string; extras: string[] }[]>`
    SELECT u.email, u.role, r.name AS "roleName",
           ARRAY(SELECT access FROM member_access m WHERE m.user_id = u.id ORDER BY access) AS extras
    FROM users u JOIN roles r ON r.id = u.role_id ORDER BY u.email`;
  const [{ events }] = await db<{ events: number }[]>`SELECT COUNT(*)::int AS events FROM access_events`;
  const [{ mode }] = await db<{ mode: string }[]>`
    SELECT COALESCE((SELECT value #>> '{}' FROM workspace_settings WHERE key = 'access_gate'), 'log') AS mode`;
  const [records] = await db`
    SELECT (SELECT COUNT(*)::int FROM after_sales_cases) AS "afterSales",
           (SELECT COUNT(*)::int FROM transfer_orders) AS transfers,
           (SELECT COUNT(*)::int FROM accounting_entries) AS rmb,
           (SELECT COUNT(*)::int FROM bank_transactions) AS payments,
           (SELECT COUNT(*)::int FROM web_submissions) AS leads,
           (SELECT COUNT(*)::int FROM fb_chat_threads) AS chats,
           (SELECT lifecycle FROM orders WHERE paypal_txn_id = 'QAPREVIEW0000001') AS "alexPo"`;
  return { users, events, mode, records: { ...records } };
}

describe('seed-access-test-users', () => {
  beforeEach(async () => { await resetDb(); });

  it('refuses a database that is not local, before connecting', () => {
    const r = run('postgres://u:p@db.example.invalid:5432/prod');
    expect(r.status).toBe(1);
    expect(r.stdout + r.stderr).toContain('db.example.invalid, which is not a local database');
  });

  it('refuses under NODE_ENV=production, even on a local database', async () => {
    const before = await state();
    const r = runIn('production', TEST_DATABASE_URL);
    expect(r.status).toBe(1);
    expect(r.stdout + r.stderr).toContain('NODE_ENV is production');
    expect(await state()).toEqual(before);
  });

  it('leaves the mode alone and gives only the eBay desk while limits are tested', async () => {
    const r = run(TEST_DATABASE_URL);
    expect(r.status, r.stderr).toBe(0);
    const { users, mode } = await state();
    expect(mode).toBe('log');
    const priya = users.find((u) => u.email === 'priya@recycleservers.io')!;
    expect(priya.extras).toEqual(['ebay.view']);
    expect(users.find((u) => u.email === 'diego@recycleservers.io')!.roleName).toBe('Purchaser');
    expect(r.stdout).toContain('Not done while access limits are being tested');

    const first = await state();
    const again = run(TEST_DATABASE_URL);
    expect(again.status, again.stderr).toBe(0);
    expect(await state()).toEqual(first);
  });

  it('with --limits-on makes every test user, and a second run changes nothing', async () => {
    expect(run(TEST_DATABASE_URL, '--limits-on').status).toBe(0);
    const first = await state();
    expect(first.mode).toBe('enforce');
    const of = (email: string) => first.users.find((u) => u.email === email)!;
    expect(of('diego@recycleservers.io')).toMatchObject({ roleName: 'Accountant', role: 'purchaser', extras: [] });
    expect(of('yuki@recycleservers.io').roleName).toBe('Warehouse viewer');
    expect(of('lina@recycleservers.io').roleName).toBe('Empty role');
    expect(of('omar@recycleservers.io')).toMatchObject({ roleName: 'Purchaser', extras: ['sellorders.view'] });
    expect(of('elena@recycleservers.io').role).toBe('ebay');
    expect(first.records).toEqual({ afterSales: 1, transfers: 1, rmb: 3, payments: 3, leads: 1, chats: 1, alexPo: 'ready_to_pay' });

    const again = run(TEST_DATABASE_URL);
    expect(again.status, again.stderr).toBe(0);
    expect(await state()).toEqual(first);
  });

  it('puts back a test user a QA case moved, as the system', async () => {
    expect(run(TEST_DATABASE_URL, '--limits-on').status).toBe(0);
    const db = getTestDb();
    await db`UPDATE users SET role_id = 'purchaser' WHERE email = 'diego@recycleservers.io'`;
    expect(run(TEST_DATABASE_URL).status).toBe(0);
    const [diego] = await db<{ roleName: string; actor: string | null }[]>`
      SELECT r.name AS "roleName",
             (SELECT actor_id FROM access_events e WHERE e.user_id = u.id ORDER BY created_at DESC LIMIT 1) AS actor
      FROM users u JOIN roles r ON r.id = u.role_id WHERE u.email = 'diego@recycleservers.io'`;
    expect(diego).toEqual({ roleName: 'Accountant', actor: null });
  });
});
