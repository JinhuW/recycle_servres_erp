#!/usr/bin/env tsx
// Puts the QA test users for access control in place on a local database, on
// top of `pnpm db:seed` (docs/qa/access-control-release-1.md). Running it again
// changes nothing, and puts back any test user a QA case moved.
//
//   pnpm db:seed:access               leaves the gate's mode alone
//   pnpm db:seed:access --limits-on   turns access limits on first
//
// Local only, like seed.mjs: the dev database is replaced from production every
// night, so test users there would vanish, and none may ever reach production.
//
// Every write goes through the services the API uses (services/roles.ts,
// services/members.ts) with no actor, so the history shows "System", not a
// person. Those services refuse a custom role or a widening extra while access
// limits only log, so in that mode this script does what the mode allows (the
// eBay desk) and says what it skipped. Runs under tsx, which resolves the
// services' extensionless imports.
//
// It also adds one record of each kind the demo seed has none of, so each
// view-only page has something to open: an after-sales case, a transfer and
// RMB entries (made through the API in-process, as Alex), and bank payments, a
// website lead and a Facebook chat (rows, as the outside services would write
// them).

import postgres from 'postgres';
import './load-env.mjs';
import { dbTarget, destructiveRefusal } from '../src/lib/dbTarget.ts';

const PASSWORD = 'demo';

const CUSTOM_ROLES = [
  { name: 'Accountant', access: ['payments.view', 'rmb.view'] },
  { name: 'Warehouse viewer', access: ['inventory.view', 'transfers.view'] },
  { name: 'Empty role', access: [] },
];

// role: a built-in role id, or the name of one of CUSTOM_ROLES.
const TEST_USERS = [
  { email: 'alex@recycleservers.io', role: 'manager', extras: [], use: 'Manager: edits roles and members, previews' },
  { email: 'sofia@recycleservers.io', role: 'manager', extras: [], use: 'Second Manager: last-manager refusal, signs herself out' },
  { email: 'marcus@recycleservers.io', role: 'purchaser', extras: [], use: 'Purchaser as today' },
  { email: 'priya@recycleservers.io', role: 'purchaser', extras: ['ebay.view'], use: 'Purchaser with the eBay desk' },
  { email: 'elena@recycleservers.io', role: 'ebay', extras: [], use: 'eBay operator: eBay only, no phone' },
  { email: 'diego@recycleservers.io', role: 'Accountant', extras: [], use: 'Custom role, two view-only tabs' },
  { email: 'yuki@recycleservers.io', role: 'Warehouse viewer', extras: [], use: 'Custom role, stock and transfers' },
  { email: 'lina@recycleservers.io', role: 'Empty role', extras: [], use: 'Custom role with nothing: Home only' },
  { email: 'omar@recycleservers.io', role: 'purchaser', extras: ['sellorders.view'], use: 'Purchaser plus one extra tab' },
];

const EXTRA_LABELS = { 'ebay.view': 'eBay', 'sellorders.view': 'Sell orders (view only)' };

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set. Add it to repo-root .env');
  process.exit(1);
}
const refusal = destructiveRefusal(url, 'seed-access-test-users', 'ALLOW_DESTRUCTIVE_SEED', process.env);
if (refusal) {
  console.error(refusal);
  process.exit(1);
}

// Loaded only once the target is known to be local. The in-process API logs a line per request; only trouble belongs here.
process.env.LOG_LEVEL ??= 'warn';
const {
  createRole, editRole, listRoles, setGateMode, setMemberExtras,
} = await import('../src/services/roles.ts');
const { updateMember } = await import('../src/services/members.ts');
const { default: app } = await import('../src/index.ts');
const { closeSharedDb } = await import('../src/db.ts');
const { committedQtySql } = await import('../src/lib/sellCommitment.ts');

const limitsOn = process.argv.includes('--limits-on');
const sql = postgres(url, { max: 2, onnotice: () => {} });

const sameSet = (a, b) => a.length === b.length && a.every((k) => b.includes(k));

try {
  console.log(`access test users on ${dbTarget(url).host}/${dbTarget(url).database}`);
  const users = await sql`
    SELECT id, email, name, role_id AS "roleId", active FROM users
    WHERE email IN ${sql(TEST_USERS.map((u) => u.email))}`;
  const byEmail = new Map(users.map((u) => [u.email, u]));
  const missing = TEST_USERS.filter((u) => !byEmail.has(u.email)).map((u) => u.email);
  if (missing.length > 0) {
    throw new Error(`missing demo users (${missing.join(', ')}). Run pnpm db:seed first.`);
  }
  const archived = users.filter((u) => !u.active).map((u) => u.email);
  if (archived.length > 0) throw new Error(`archived test users (${archived.join(', ')}). Restore them in Settings ▸ Members.`);

  let { mode } = await listRoles(sql);
  if (limitsOn && mode !== 'enforce') {
    await setGateMode(sql, 'enforce', null);
    mode = 'enforce';
    console.log('· turned access limits on (--limits-on)');
  }
  const enforcing = mode === 'enforce';
  console.log(enforcing ? '· access limits are on' : '· access limits are being tested (log); custom roles are skipped');

  // Role names are unique without regard to case, as the service checks them.
  const roleIds = { manager: 'manager', purchaser: 'purchaser', ebay: 'ebay' };
  if (enforcing) {
    for (const want of CUSTOM_ROLES) {
      const { roles } = await listRoles(sql);
      const have = roles.find((r) => r.name.toLowerCase() === want.name.toLowerCase());
      if (!have) {
        roleIds[want.name] = (await createRole(sql, want, null)).id;
        console.log(`· created role ${want.name}`);
      } else {
        roleIds[want.name] = have.id;
        if (!sameSet(have.access, want.access)) {
          await editRole(sql, have.id, { access: want.access }, null);
          console.log(`· reset role ${want.name}`);
        }
      }
    }
  }

  const skipped = [];
  for (const u of TEST_USERS) {
    const row = byEmail.get(u.email);
    const roleId = roleIds[u.role];
    const widens = u.extras.some((k) => k !== 'ebay.view');
    if (!roleId || (widens && !enforcing)) {
      skipped.push(u.email);
      continue;
    }
    if (row.roleId !== roleId) {
      await updateMember(sql, row.id, { roleId }, null);
      console.log(`· ${u.email} → ${u.role}`);
    }
    // Replaces whatever extras a QA case left; the service writes nothing when they match.
    await setMemberExtras(sql, row.id, u.extras, null);
  }

  await sampleRecords();

  const final = await sql`
    SELECT u.email, u.name, r.name AS role,
           COALESCE(ARRAY(SELECT access FROM member_access m WHERE m.user_id = u.id ORDER BY access), '{}') AS extras
    FROM users u JOIN roles r ON r.id = u.role_id
    WHERE u.email IN ${sql(TEST_USERS.map((t) => t.email))}`;
  const now = new Map(final.map((f) => [f.email, f]));
  console.log(`\nTest users (password "${PASSWORD}"):`);
  console.log('  ' + ['Email', 'Role', 'Extras', 'For'].map((h, i) => h.padEnd([28, 18, 24, 0][i])).join(''));
  for (const u of TEST_USERS) {
    const f = now.get(u.email);
    const extras = f.extras.map((k) => EXTRA_LABELS[k] ?? k).join(', ') || '-';
    const use = skipped.includes(u.email) ? `${u.use} (not yet: limits are off)` : u.use;
    console.log('  ' + u.email.padEnd(28) + f.role.padEnd(18) + extras.padEnd(24) + use);
  }
  if (skipped.length > 0) {
    console.log(`\nNot done while access limits are being tested: ${skipped.join(', ')}.`);
    console.log('Turn access limits on (Settings ▸ Roles), then run this again, or run it with --limits-on.');
  }
} catch (e) {
  console.error('✗ seed-access-test-users failed:', e.message ?? e);
  process.exitCode = 1;
} finally {
  await sql.end();
  await closeSharedDb();
}

// ── Sample records ──────────────────────────────────────────────────────────

async function asAlex() {
  const env = { DATABASE_URL: url, DB_POOL_MAX: '2', JWT_SECRET: crypto.randomUUID() };
  const send = async (method, path, body, cookie) => {
    const res = await app.fetch(new Request(`http://seed${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Requested-By': 'recycle-erp', ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), env);
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text}`);
    return { res, body: text ? JSON.parse(text) : null };
  };
  const { res } = await send('POST', '/api/auth/login', { email: 'alex@recycleservers.io', password: PASSWORD });
  const cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  return async (method, path, body) => (await send(method, path, body, cookie)).body;
}

async function sampleRecords() {
  const made = [];
  let call;
  const alex = async () => (call ??= await asAlex());
  const [{ id: alexId }] = await sql`SELECT id FROM users WHERE email = 'alex@recycleservers.io'`;

  let [asCase] = await sql`SELECT id FROM after_sales_cases WHERE sell_order_id = 'SO-4003' LIMIT 1`;
  if (!asCase) {
    const [line] = await sql`SELECT id FROM sell_order_lines WHERE sell_order_id = 'SO-4003' ORDER BY position LIMIT 1`;
    asCase = await (await alex())('POST', '/api/after-sales', {
      sellOrderId: 'SO-4003', issue: 'Two sticks failed memtest', lines: [{ sellOrderLineId: line.id, qty: 1 }],
      resolution: 'discount', amount: 40,
    });
    made.push('an after-sales case on SO-4003');
  }

  const [hadTransfer] = await sql`SELECT id FROM transfer_orders LIMIT 1`;
  if (!hadTransfer) {
    const [lot] = await sql`
      SELECT ol.id, COALESCE(ol.warehouse_id, o.warehouse_id) AS warehouse_id
      FROM order_lines ol JOIN orders o ON o.id = ol.order_id
      WHERE ol.status = 'Done' AND ol.qty > ${committedQtySql(sql, sql`ol.id`)}
        AND COALESCE(ol.warehouse_id, o.warehouse_id) IS NOT NULL
      ORDER BY o.created_at DESC, ol.id LIMIT 1`;
    const [dest] = await sql`SELECT id FROM warehouses WHERE id <> ${lot.warehouse_id} ORDER BY id LIMIT 1`;
    await (await alex())('POST', '/api/inventory/transfer', {
      toWarehouseId: dest.id, note: 'Rebalance', lines: [{ id: lot.id, qty: 1 }], confirmDrafts: true,
    });
    made.push('a transfer');
  }

  const day = new Date().toISOString().slice(0, 10);
  for (const e of [
    { direction: 'in', kind: 'sale', targetId: 'SO-4005', amount: 700, counterparty: 'Wei' },
    { direction: 'out', kind: 'after_sales', targetId: asCase.id, amount: 280, counterparty: 'Wei' },
    { direction: 'out', kind: 'other', amount: 90, counterparty: 'Courier' },
  ]) {
    const [had] = await sql`SELECT 1 FROM accounting_entries WHERE counterparty = ${e.counterparty} AND kind = ${e.kind}`;
    if (had) continue;
    await (await alex())('POST', '/api/accounting/entries', {
      ...e, currency: 'CNY', method: 'wechat', occurredOn: day, managerId: alexId, note: 'Sample for QA',
    });
    made.push(`an RMB entry (${e.kind})`);
  }

  await sql`
    INSERT INTO bank_accounts (source, external_id, name) VALUES ('mercury', 'qa-acct', 'Checking')
    ON CONFLICT DO NOTHING`;
  const [{ id: accountId }] = await sql`SELECT id FROM bank_accounts WHERE external_id = 'qa-acct'`;
  const posted = new Date(Date.now() - 3 * 86_400_000).toISOString();
  for (const p of [
    { externalId: 'qa-po', amount: -1200, counterparty: 'Supplier Lin', orderId: 'PO-1289', soId: null, note: null },
    { externalId: 'qa-so', amount: 2400, counterparty: 'Northwind', orderId: null, soId: 'SO-4005', note: null },
    { externalId: 'qa-free', amount: -85, counterparty: 'Shell', orderId: null, soId: null, note: 'Fuel for the pickup' },
  ]) {
    const [had] = await sql`SELECT 1 FROM bank_transactions WHERE source = 'mercury' AND external_id = ${p.externalId}`;
    if (had) continue;
    const linked = p.orderId !== null || p.soId !== null;
    await sql`
      INSERT INTO bank_transactions
        (source, external_id, account_id, posted_at, amount, counterparty, raw, order_id, sell_order_id,
         link_kind, linked_at, linked_by, settle_status, note, note_by, note_at)
      VALUES ('mercury', ${p.externalId}, ${accountId}, ${posted}, ${p.amount}, ${p.counterparty}, '{}',
        ${p.orderId}, ${p.soId}, ${linked ? 'payment' : null}, ${linked ? sql`NOW()` : null},
        ${linked ? alexId : null}, 'settled', ${p.note}, ${p.note ? alexId : null}, ${p.note ? sql`NOW()` : null})`;
    made.push(`a bank payment (${p.counterparty})`);
  }

  const lead = await sql`
    INSERT INTO web_submissions (id, site, kind, status, name, email, payload, staff_note, handled_by)
    VALUES ('R4C-9001', 'ram4cash', 'sell_lot', 'contacted', 'Dana Ruiz', 'dana@example.com',
      ${sql.json({ email: 'dana@example.com', notes: null, source: 'web', handoff: 'ship', pickup_location: null,
        lines: [{ category: 'RAM', qty: 8, fields: { part_number: 'M393A4K40CB2-CTD' } }] })},
      'Called twice', ${alexId})
    ON CONFLICT (id) DO NOTHING RETURNING id`;
  if (lead.length > 0) {
    await sql`
      INSERT INTO web_submission_messages (submission_id, direction, from_addr, to_addr, subject, body_text, message_id, status)
      VALUES ('R4C-9001', 'in', 'dana@example.com', 'buy@recycleservers.com', 'Your lot',
        'Still selling, can ship Monday', '<qa-1@example.com>', 'received')`;
    made.push('a website lead (R4C-9001)');
  }

  const [hadChat] = await sql`SELECT 1 FROM fb_chat_accounts WHERE fb_uid = '100000000001'`;
  if (!hadChat) {
    const [account] = await sql`
      INSERT INTO fb_chat_accounts (fb_uid, label, no, ext_version, last_seen_at)
      VALUES ('100000000001', 'Denver Buyer', 1, '0.3.0', NOW()) RETURNING id`;
    const [thread] = await sql`
      INSERT INTO fb_chat_threads (account_id, fb_thread_id, buyer_name, buyer_location, listing_title,
        last_seq, last_inbound_seq, read_seq, last_inbound_at)
      VALUES (${account.id}, 'qa-thread', 'Jaden', 'Denver, CO', 'Server RAM wanted', 1, 1, 0, NOW()) RETURNING id`;
    await sql`
      INSERT INTO fb_chat_messages (thread_id, seq, direction, source, body)
      VALUES (${thread.id}, 1, 'in', 'facebook', 'Do you take DDR3?')`;
    made.push('a Facebook chat (Jaden)');
  }

  // A PO of Alex's own at Ready to Pay: a preview reads only the manager's own
  // POs, and the guide marks this one Done while previewing Purchaser.
  let [po] = await sql`SELECT id, lifecycle FROM orders WHERE paypal_txn_id = 'QAPREVIEW0000001'`;
  if (!po) {
    po = await (await alex())('POST', '/api/orders', {
      paypalTxnId: 'QAPREVIEW0000001', category: 'RAM', warehouseId: 'WH-LA1',
      lines: [{
        category: 'RAM', brand: 'Samsung', capacity: '32GB', type: 'DDR4', classification: 'RDIMM',
        speed: '3200', partNumber: 'M393A4K40DB3-CWE', condition: 'Pulled — Tested', qty: 4, unitCost: 38,
      }],
    });
  }
  if (po.lifecycle !== 'ready_to_pay' && po.lifecycle !== 'done') {
    await (await alex())('POST', `/api/orders/${po.id}/advance`, { toStage: 'ready_to_pay' });
    made.push(`Alex's ${po.id} at Ready to Pay`);
  }

  if (made.length > 0) console.log(`· sample records: ${made.join(', ')}`);
}
