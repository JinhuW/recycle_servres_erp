import { describe, it, expect, beforeEach } from 'vitest';
import { resetDb, getTestDb } from './helpers/db';
import { api, multipart, testEnv } from './helpers/app';
import { loginAs, ALEX, MARCUS, PRIYA } from './helpers/auth';
import { syncBankTransactions } from '../src/banktx/sync';
import { stubPaypalProvider } from '../src/banktx/stub';
import { fakeProvider } from './helpers/bankProvider';

// "A company-paid PO must carry a payment transaction id before it can leave
// Draft" — enforced in advanceOrderTx, so every caller is covered, and scoped
// by the migration-0115 cutoff so orders that predate the rule stay exempt.
// Its self-paid twin (0126): the chat with the seller, as a Submission
// attachment, before the order leaves Draft. And the cash twin (0128): a
// company PO settled in cash carries a screenshot of the amount paid, as a
// Payment attachment. Cash is retired as a choice since: only a PO saved as
// cash before keeps it, so these tests write it in SQL.

async function legacyCash(id: string): Promise<void> {
  await getTestDb()`UPDATE orders SET payment_method = 'cash' WHERE id = ${id}`;
}

const PNG = () => new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'chat.png', { type: 'image/png' });

async function attachChat(token: string, id: string): Promise<void> {
  const up = await multipart(`/api/orders/${id}/status-meta/Submission/attachments`,
    { file: PNG() }, { token });
  expect(up.status).toBe(200);
}

async function attachPaymentShot(token: string, id: string): Promise<void> {
  const up = await multipart(`/api/orders/${id}/status-meta/Payment/attachments`,
    { file: PNG() }, { token });
  expect(up.status).toBe(200);
}

const LINE = {
  category: 'RAM', brand: 'Samsung', capacity: '32GB', type: 'DDR4',
  classification: 'RDIMM', speed: '3200', partNumber: 'M393A4K40DB3-CWE',
  condition: 'Pulled — Tested', qty: 2, unitCost: 60,
};

async function createOrder(token: string, payment: 'company' | 'self'): Promise<string> {
  const r = await api<{ id: string }>('POST', '/api/orders', {
    token,
    body: { category: 'RAM', warehouseId: 'WH-LA1', payment, lines: [LINE] },
  });
  expect(r.status).toBe(201);
  return r.body.id;
}

async function lifecycleOf(token: string, id: string): Promise<string> {
  const got = await api<{ order: { lifecycle: string } }>('GET', `/api/orders/${id}`, { token });
  return got.body.order.lifecycle;
}

describe('company-pay POs need a transaction ID to leave Draft', () => {
  beforeEach(async () => { await resetDb(); });

  it('refuses the advance and leaves the PO in Draft', async () => {
    const { token } = await loginAs(MARCUS);
    const id = await createOrder(token, 'company');

    const r = await api<{ error: string }>('POST', `/api/orders/${id}/advance`, { token });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/transaction ID/i);
    expect(await lifecycleOf(token, id)).toBe('draft');
  });

  it('advances once the transaction ID is saved', async () => {
    const { token } = await loginAs(MARCUS);
    const id = await createOrder(token, 'company');

    const patched = await api('PATCH', `/api/orders/${id}`, {
      token, body: { paypalTxnId: '7AB12345CD678901E' },
    });
    expect(patched.status).toBe(200);

    const r = await api('POST', `/api/orders/${id}/advance`, { token });
    expect(r.status).toBe(200);
    expect(await lifecycleOf(token, id)).toBe('in_transit');
  });

  it('never asks a self-pay PO for a transaction ID', async () => {
    const { token } = await loginAs(MARCUS);
    const id = await createOrder(token, 'self');
    await attachChat(token, id);

    const r = await api('POST', `/api/orders/${id}/advance`, { token });
    expect(r.status).toBe(200);
    expect(await lifecycleOf(token, id)).toBe('in_transit');
  });

  it('is answered by a linked PayPal or Mercury payment, with no id typed', async () => {
    const { token } = await loginAs(MARCUS);
    const id = await createOrder(token, 'company');
    await syncBankTransactions(testEnv, [fakeProvider('mercury', [{ externalId: 'merc-wire-1', amount: -120 }])]);
    const sql = getTestDb();
    const [row] = await sql<{ id: string }[]>`SELECT id FROM bank_transactions WHERE external_id = 'merc-wire-1'`;
    const { token: mTok } = await loginAs(ALEX);
    const linked = await api('POST', `/api/bank-transactions/${row.id}/link`, { token: mTok, body: { orderId: id, kind: 'cost' } });
    expect(linked.status).toBe(200);

    const got = await api<{ order: { txnRequired: boolean; paypalTxnId: string | null; blockers: string[] } }>(
      'GET', `/api/orders/${id}`, { token });
    expect(got.body.order.paypalTxnId).toBeNull();
    expect(got.body.order.txnRequired).toBe(false);
    expect(got.body.order.blockers).not.toContain('missingTxnId');

    const r = await api('POST', `/api/orders/${id}/advance`, { token });
    expect(r.status).toBe(200);
    expect(await lifecycleOf(token, id)).toBe('in_transit');
  });

  it('a reversed or failed linked payment no longer stands in for the transaction id', async () => {
    const { token } = await loginAs(MARCUS);
    const id = await createOrder(token, 'company');
    await syncBankTransactions(testEnv, [fakeProvider('mercury', [{ externalId: 'merc-wire-2', amount: -120 }])]);
    const sql = getTestDb();
    const [row] = await sql<{ id: string }[]>`SELECT id FROM bank_transactions WHERE external_id = 'merc-wire-2'`;
    const { token: mTok } = await loginAs(ALEX);
    const linked = await api('POST', `/api/bank-transactions/${row.id}/link`, { token: mTok, body: { orderId: id, kind: 'cost' } });
    expect(linked.status).toBe(200);

    const blockersWhen = async (status: string): Promise<{ txnRequired: boolean; kinds: string[] }> => {
      await sql`UPDATE bank_transactions SET settle_status = ${status} WHERE id = ${row.id}`;
      const got = await api<{ order: { txnRequired: boolean; blockers: string[] } }>(
        'GET', `/api/orders/${id}`, { token });
      return { txnRequired: got.body.order.txnRequired, kinds: got.body.order.blockers };
    };

    for (const dead of ['reversed', 'failed']) {
      const got = await blockersWhen(dead);
      expect(got.txnRequired, dead).toBe(true);
      expect(got.kinds, dead).toContain('missingTxnId');
      const r = await api<{ error: string }>('POST', `/api/orders/${id}/advance`, { token });
      expect(r.status, dead).toBe(409);
      expect(r.body.error).toMatch(/transaction ID/i);
      expect(await lifecycleOf(token, id)).toBe('draft');
    }

    // Pending is money on its way: it answers the rule as a settled one does.
    const pending = await blockersWhen('pending');
    expect(pending.txnRequired).toBe(false);
    expect(pending.kinds).not.toContain('missingTxnId');
    const r = await api('POST', `/api/orders/${id}/advance`, { token });
    expect(r.status).toBe(200);
    expect(await lifecycleOf(token, id)).toBe('in_transit');
  });

  // A pair carries the PO on both legs. PayPal reverses in place, and the
  // Mercury leg that funded the payment stays settled: it is not a payment.
  it('reads a paired payment by its PayPal leg', async () => {
    const { token } = await loginAs(MARCUS);
    const id = await createOrder(token, 'company');
    const txn = '5RV98765TX432109P';
    await syncBankTransactions(testEnv, [
      fakeProvider('paypal', [{ externalId: txn, amount: -120 }]),
      fakeProvider('mercury', [{ externalId: 'merc-settle-3', amount: -120, paypalTxnId: txn }]),
    ]);
    const sql = getTestDb();
    const legs = await sql<{ id: string; source: string; pair_id: string | null }[]>`
      SELECT id, source, pair_id FROM bank_transactions WHERE external_id IN (${txn}, 'merc-settle-3')`;
    expect(legs.every(l => l.pair_id !== null)).toBe(true);
    const { token: mTok } = await loginAs(ALEX);
    const linked = await api('POST', `/api/bank-transactions/${legs[0].id}/link`, { token: mTok, body: { orderId: id, kind: 'cost' } });
    expect(linked.status).toBe(200);

    const required = async (): Promise<boolean> => (await api<{ order: { txnRequired: boolean } }>(
      'GET', `/api/orders/${id}`, { token })).body.order.txnRequired;
    expect(await required()).toBe(false);
    await sql`UPDATE bank_transactions SET settle_status = 'reversed' WHERE external_id = ${txn}`;
    expect(await required()).toBe(true);
  });

  it('lifts the rule for a PO saved as cash before cash was retired', async () => {
    const { token } = await loginAs(MARCUS);
    const id = await createOrder(token, 'company');
    await legacyCash(id);
    await attachPaymentShot(token, id);

    const got = await api<{ order: { txnRequired: boolean; paymentMethod: string | null } }>(
      'GET', `/api/orders/${id}`, { token });
    expect(got.body.order.txnRequired).toBe(false);
    expect(got.body.order.paymentMethod).toBe('cash');

    const r = await api('POST', `/api/orders/${id}/advance`, { token });
    expect(r.status).toBe(200);
    expect(await lifecycleOf(token, id)).toBe('in_transit');
  });

  it('answers a cash edit of a PO that does not exist with 404, not the cash refusal', async () => {
    const { token } = await loginAs(ALEX);
    const r = await api('PATCH', '/api/orders/SO-NOPE-0', { token, body: { paymentMethod: 'cash' } });
    expect(r.status).toBe(404);
  });

  it('holds a manager stage-jump to the same rule', async () => {
    const { token: pTok } = await loginAs(MARCUS);
    const id = await createOrder(pTok, 'company');

    const { token: mTok } = await loginAs(ALEX);
    const r = await api<{ error: string }>('POST', `/api/orders/${id}/advance`, {
      token: mTok, body: { toStage: 'done' },
    });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/transaction ID/i);
    expect(await lifecycleOf(mTok, id)).toBe('draft');
  });

  it('exempts a PO created before the cutoff', async () => {
    const { token } = await loginAs(MARCUS);
    const id = await createOrder(token, 'company');

    // The cutoff is stamped when 0115 runs, i.e. when this worker's template
    // was built — so backdating the order is what puts it on the old side.
    const sql = getTestDb();
    await sql`UPDATE orders SET created_at = NOW() - INTERVAL '30 days' WHERE id = ${id}`;

    const got = await api<{ order: { txnRequired: boolean } }>(
      'GET', `/api/orders/${id}`, { token });
    expect(got.body.order.txnRequired).toBe(false);

    const r = await api('POST', `/api/orders/${id}/advance`, { token });
    expect(r.status).toBe(200);
    expect(await lifecycleOf(token, id)).toBe('in_transit');
  });

  it('reports txnRequired so the shells can refuse before the round-trip', async () => {
    const { token } = await loginAs(MARCUS);
    const company = await createOrder(token, 'company');
    const self = await createOrder(token, 'self');

    const a = await api<{ order: { txnRequired: boolean } }>(
      'GET', `/api/orders/${company}`, { token });
    expect(a.body.order.txnRequired).toBe(true);

    const b = await api<{ order: { txnRequired: boolean } }>(
      'GET', `/api/orders/${self}`, { token });
    expect(b.body.order.txnRequired).toBe(false);
  });
});

// "…and it must be one of our PayPal account's transactions" — the id is
// checked against the synced PayPal rows in bank_transactions, at the same
// door. The rule is live only once a PayPal account has synced into the
// environment, which is why the block above passes any id at all.
describe('company-pay POs need a transaction ID we synced from PayPal', () => {
  beforeEach(async () => { await resetDb(); });

  // The stub provider's canned rows, no PayPal keys needed.
  const KNOWN = '7AB12345CD678901E';
  const UNKNOWN = 'NOSUCHTXN00000001';

  async function seedPaypal(): Promise<void> {
    await syncBankTransactions(testEnv, [stubPaypalProvider()]);
  }

  async function setTxn(token: string, id: string, txn: string): Promise<void> {
    const r = await api('PATCH', `/api/orders/${id}`, { token, body: { paypalTxnId: txn } });
    expect(r.status).toBe(200);
  }

  it('refuses an ID that is not among the synced PayPal transactions', async () => {
    await seedPaypal();
    const { token } = await loginAs(MARCUS);
    const id = await createOrder(token, 'company');
    await setTxn(token, id, UNKNOWN);

    const r = await api<{ error: string; paypalTxnId: string }>(
      'POST', `/api/orders/${id}/advance`, { token });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/PayPal account/i);
    expect(r.body.paypalTxnId).toBe(UNKNOWN);
    expect(await lifecycleOf(token, id)).toBe('draft');
  });

  it('advances on an ID that a synced PayPal row carries', async () => {
    await seedPaypal();
    const { token } = await loginAs(MARCUS);
    const id = await createOrder(token, 'company');
    await setTxn(token, id, KNOWN);

    const r = await api('POST', `/api/orders/${id}/advance`, { token });
    expect(r.status).toBe(200);
    expect(await lifecycleOf(token, id)).toBe('in_transit');
  });

  it('holds a manager stage-jump to the same rule', async () => {
    await seedPaypal();
    const { token: pTok } = await loginAs(MARCUS);
    const id = await createOrder(pTok, 'company');
    await setTxn(pTok, id, UNKNOWN);

    const { token: mTok } = await loginAs(ALEX);
    const r = await api<{ error: string }>('POST', `/api/orders/${id}/advance`, {
      token: mTok, body: { toStage: 'done' },
    });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/PayPal account/i);
    expect(await lifecycleOf(mTok, id)).toBe('draft');
  });

  it('is off until a PayPal account has synced into the environment', async () => {
    // No sync at all: the table is empty, as on a dev box without PayPal
    // keys, and any id passes — the case every other test file relies on.
    const { token } = await loginAs(MARCUS);
    const id = await createOrder(token, 'company');
    await setTxn(token, id, UNKNOWN);

    const r = await api('POST', `/api/orders/${id}/advance`, { token });
    expect(r.status).toBe(200);
    expect(await lifecycleOf(token, id)).toBe('in_transit');
  });

  // An account has synced but the payment has not arrived yet — the
  // six-hourly gap. Whether the advance pulls PayPal first depends on whether
  // PayPal is configured; two orders, because the one that advanced is no
  // longer a Draft to refuse.
  async function seedAccountOnly(): Promise<void> {
    const sql = getTestDb();
    await sql`INSERT INTO bank_accounts (source, external_id, name) VALUES ('paypal', 'primary', 'stub')`;
  }

  it('refuses without pulling when PayPal is not configured', async () => {
    await seedAccountOnly();
    const { token } = await loginAs(MARCUS);
    const id = await createOrder(token, 'company');
    await setTxn(token, id, KNOWN);

    const r = await api<{ error: string }>('POST', `/api/orders/${id}/advance`, { token });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/PayPal account/i);
    expect(await lifecycleOf(token, id)).toBe('draft');
  });

  it('pulls PayPal once before deciding when it is configured', async () => {
    await seedAccountOnly();
    const { token } = await loginAs(MARCUS);
    const id = await createOrder(token, 'company');
    await setTxn(token, id, KNOWN);

    const r = await api('POST', `/api/orders/${id}/advance`, {
      token, env: { BANKTX_STUB: '1' },
    });
    expect(r.status).toBe(200);
    expect(await lifecycleOf(token, id)).toBe('in_transit');
    const sql = getTestDb();
    const rows = await sql`
      SELECT 1 FROM bank_transactions WHERE source = 'paypal' AND paypal_txn_id = ${KNOWN}`;
    expect(rows.length).toBe(1);
  });

  it('does not pull for an id that cannot be a PayPal transaction', async () => {
    await seedAccountOnly();
    const { token } = await loginAs(MARCUS);
    const id = await createOrder(token, 'company');
    await setTxn(token, id, 'CASH');

    const r = await api<{ error: string }>('POST', `/api/orders/${id}/advance`, {
      token, env: { BANKTX_STUB: '1' },
    });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/PayPal account/i);
    expect(await lifecycleOf(token, id)).toBe('draft');
    // The stub provider would have written its rows had the pull run.
    const sql = getTestDb();
    const rows = await sql`SELECT 1 FROM bank_transactions WHERE source = 'paypal'`;
    expect(rows.length).toBe(0);
  });
});

describe('self-pay POs need the chat with the seller to leave Draft', () => {
  beforeEach(async () => { await resetDb(); });

  it('refuses the advance until a Submission attachment exists', async () => {
    const { token } = await loginAs(MARCUS);
    const id = await createOrder(token, 'self');

    const r = await api<{ error: string }>('POST', `/api/orders/${id}/advance`, { token });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/chat history/i);
    expect(await lifecycleOf(token, id)).toBe('draft');

    await attachChat(token, id);
    const again = await api('POST', `/api/orders/${id}/advance`, { token });
    expect(again.status).toBe(200);
    expect(await lifecycleOf(token, id)).toBe('in_transit');
  });

  it('holds a manager stage-jump to the same rule', async () => {
    const { token: pTok } = await loginAs(MARCUS);
    const id = await createOrder(pTok, 'self');

    const { token: mTok } = await loginAs(ALEX);
    const r = await api<{ error: string }>('POST', `/api/orders/${id}/advance`, {
      token: mTok, body: { toStage: 'reviewing' },
    });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/chat history/i);
    expect(await lifecycleOf(mTok, id)).toBe('draft');
  });

  it('exempts a PO created before the cutoff, and says so', async () => {
    const { token } = await loginAs(MARCUS);
    const id = await createOrder(token, 'self');
    const sql = getTestDb();
    await sql`UPDATE orders SET created_at = NOW() - INTERVAL '30 days' WHERE id = ${id}`;

    const got = await api<{ order: { chatShotRequired: boolean } }>(
      'GET', `/api/orders/${id}`, { token });
    expect(got.body.order.chatShotRequired).toBe(false);

    const r = await api('POST', `/api/orders/${id}/advance`, { token });
    expect(r.status).toBe(200);
  });

  it('reports chatShotRequired so the shells can refuse before the round-trip', async () => {
    const { token } = await loginAs(MARCUS);
    const self = await createOrder(token, 'self');
    const company = await createOrder(token, 'company');

    const a = await api<{ order: { chatShotRequired: boolean } }>(
      'GET', `/api/orders/${self}`, { token });
    expect(a.body.order.chatShotRequired).toBe(true);
    const b = await api<{ order: { chatShotRequired: boolean } }>(
      'GET', `/api/orders/${company}`, { token });
    expect(b.body.order.chatShotRequired).toBe(false);
  });
});

describe('cash-paid POs need a screenshot of the amount to leave Draft', () => {
  beforeEach(async () => { await resetDb(); });

  async function cashOrder(token: string): Promise<string> {
    const id = await createOrder(token, 'company');
    await legacyCash(id);
    return id;
  }

  it('refuses the advance until a Payment attachment exists', async () => {
    const { token } = await loginAs(MARCUS);
    const id = await cashOrder(token);

    const r = await api<{ error: string }>('POST', `/api/orders/${id}/advance`, { token });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/paid in cash/i);
    expect(await lifecycleOf(token, id)).toBe('draft');

    await attachPaymentShot(token, id);
    const again = await api('POST', `/api/orders/${id}/advance`, { token });
    expect(again.status).toBe(200);
    expect(await lifecycleOf(token, id)).toBe('in_transit');
  });

  it('is not satisfied by a Submission attachment', async () => {
    const { token } = await loginAs(MARCUS);
    const id = await cashOrder(token);
    await attachChat(token, id);

    const r = await api<{ error: string }>('POST', `/api/orders/${id}/advance`, { token });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/paid in cash/i);
  });

  it('holds a manager stage-jump to the same rule', async () => {
    const { token: pTok } = await loginAs(MARCUS);
    const id = await cashOrder(pTok);

    const { token: mTok } = await loginAs(ALEX);
    const r = await api<{ error: string }>('POST', `/api/orders/${id}/advance`, {
      token: mTok, body: { toStage: 'reviewing' },
    });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/paid in cash/i);
    expect(await lifecycleOf(mTok, id)).toBe('draft');
  });

  it('exempts a PO created before the cutoff, and says so', async () => {
    const { token } = await loginAs(MARCUS);
    const id = await cashOrder(token);
    const sql = getTestDb();
    await sql`UPDATE orders SET created_at = NOW() - INTERVAL '30 days' WHERE id = ${id}`;

    const got = await api<{ order: { cashShotRequired: boolean } }>(
      'GET', `/api/orders/${id}`, { token });
    expect(got.body.order.cashShotRequired).toBe(false);

    const r = await api('POST', `/api/orders/${id}/advance`, { token });
    expect(r.status).toBe(200);
  });

  it('reports cashShotRequired so the shells can refuse before the round-trip', async () => {
    const { token } = await loginAs(MARCUS);
    const cash = await cashOrder(token);
    const paypal = await createOrder(token, 'company');
    const self = await createOrder(token, 'self');

    for (const [id, want] of [[cash, true], [paypal, false], [self, false]] as const) {
      const got = await api<{ order: { cashShotRequired: boolean } }>(
        'GET', `/api/orders/${id}`, { token });
      expect(got.body.order.cashShotRequired).toBe(want);
    }
  });
});

describe('paymentMethod on the PO itself', () => {
  beforeEach(async () => { await resetDb(); });

  async function methodOf(id: string): Promise<string | null> {
    const sql = getTestDb();
    const rows = await sql<{ payment_method: string | null }[]>`
      SELECT payment_method FROM orders WHERE id = ${id}`;
    return rows[0].payment_method;
  }

  it('rejects anything but paypal or cash', async () => {
    const { token } = await loginAs(MARCUS);
    const created = await api<{ error: string }>('POST', '/api/orders', {
      token,
      body: { category: 'RAM', warehouseId: 'WH-LA1', payment: 'company', paymentMethod: 'card', lines: [LINE] },
    });
    expect(created.status).toBe(400);

    const id = await createOrder(token, 'company');
    const patched = await api<{ error: string }>('PATCH', `/api/orders/${id}`, {
      token, body: { paymentMethod: 'card' },
    });
    expect(patched.status).toBe(400);
    expect(await methodOf(id)).toBeNull();
  });

  it('refuses cash as a new choice, at every door', async () => {
    const { token } = await loginAs(MARCUS);
    const created = await api<{ error: string }>('POST', '/api/orders', {
      token,
      body: { category: 'RAM', warehouseId: 'WH-LA1', payment: 'company', paymentMethod: 'cash', lines: [LINE] },
    });
    expect(created.status).toBe(400);
    expect(created.body.error).toMatch(/PayPal or Mercury/);

    const id = await createOrder(token, 'company');
    const patched = await api<{ error: string }>('PATCH', `/api/orders/${id}`, { token, body: { paymentMethod: 'cash' } });
    expect(patched.status).toBe(400);
    const handed = await api<{ error: string }>('POST', `/api/orders/${id}/handoff`, {
      token, body: { payment: 'company', paymentMethod: 'cash' },
    });
    expect(handed.status).toBe(400);
    expect(await methodOf(id)).toBeNull();
  });

  it('a PO saved as cash may say so again, and move to PayPal', async () => {
    const { token } = await loginAs(MARCUS);
    const id = await createOrder(token, 'company');
    await legacyCash(id);
    expect((await api('PATCH', `/api/orders/${id}`, { token, body: { paymentMethod: 'cash' } })).status).toBe(200);
    expect(await methodOf(id)).toBe('cash');
    expect((await api('PATCH', `/api/orders/${id}`, { token, body: { paymentMethod: 'paypal' } })).status).toBe(200);
    expect(await methodOf(id)).toBe('paypal');
    // Once it has moved, cash is gone for it too.
    expect((await api('PATCH', `/api/orders/${id}`, { token, body: { paymentMethod: 'cash' } })).status).toBe(400);
  });

  it('is saved by POST and PATCH, and logged', async () => {
    const { token } = await loginAs(MARCUS);
    const created = await api<{ id: string }>('POST', '/api/orders', {
      token,
      body: { category: 'RAM', warehouseId: 'WH-LA1', payment: 'company', paymentMethod: 'paypal', lines: [LINE] },
    });
    expect(created.status).toBe(201);
    expect(await methodOf(created.body.id)).toBe('paypal');

    await legacyCash(created.body.id);
    const patched = await api('PATCH', `/api/orders/${created.body.id}`, {
      token, body: { paymentMethod: 'paypal' },
    });
    expect(patched.status).toBe(200);
    expect(await methodOf(created.body.id)).toBe('paypal');

    const sql = getTestDb();
    const events = await sql<{ detail: { changes: { field: string; from: unknown; to: unknown }[] } }[]>`
      SELECT detail FROM order_events
      WHERE order_id = ${created.body.id} AND kind = 'meta_changed'
      ORDER BY created_at, id`;
    const change = events.flatMap(e => e.detail.changes).find(d => d.field === 'payment_method');
    expect(change).toMatchObject({ from: 'cash', to: 'paypal' });
  });

  it('is cleared when the PO flips to self-paid, and ignored on a self-paid create', async () => {
    const { token } = await loginAs(MARCUS);
    const created = await api<{ id: string }>('POST', '/api/orders', {
      token,
      body: { category: 'RAM', warehouseId: 'WH-LA1', payment: 'self', paymentMethod: 'cash', lines: [LINE] },
    });
    expect(created.status).toBe(201);
    expect(await methodOf(created.body.id)).toBeNull();

    const id = await createOrder(token, 'company');
    await legacyCash(id);
    const flipped = await api('PATCH', `/api/orders/${id}`, { token, body: { payment: 'self' } });
    expect(flipped.status).toBe(200);
    expect(await methodOf(id)).toBeNull();
  });

  it('is a material edit: a purchaser changing it on a Reviewing PO goes back to Draft', async () => {
    const { token } = await loginAs(MARCUS);
    const id = await createOrder(token, 'company');
    await legacyCash(id);
    await attachPaymentShot(token, id);
    const sql = getTestDb();
    await sql`UPDATE orders SET lifecycle = 'reviewing' WHERE id = ${id}`;

    const r = await api('PATCH', `/api/orders/${id}`, { token, body: { paymentMethod: 'paypal' } });
    expect(r.status).toBe(200);
    expect(await lifecycleOf(token, id)).toBe('draft');
  });
});

describe('the Payment attachment bucket', () => {
  beforeEach(async () => { await resetDb(); });

  it('is the owner\'s while the PO is open, and nobody else\'s', async () => {
    const { token: marcus } = await loginAs(MARCUS);
    const id = await createOrder(marcus, 'company');
    await attachPaymentShot(marcus, id);

    const { token: other } = await loginAs(PRIYA);
    const denied = await multipart(`/api/orders/${id}/status-meta/Payment/attachments`,
      { file: PNG() }, { token: other });
    expect(denied.status).toBe(403);

    const got = await api<{ order: { statusMeta: Record<string, { attachments: unknown[] }> } }>(
      'GET', `/api/orders/${id}`, { token: marcus });
    expect(got.body.order.statusMeta.Payment.attachments).toHaveLength(1);
  });

  it('closes with the book', async () => {
    const { token } = await loginAs(MARCUS);
    const id = await createOrder(token, 'company');
    const sql = getTestDb();
    await sql`UPDATE orders SET lifecycle = 'done' WHERE id = ${id}`;

    const denied = await multipart(`/api/orders/${id}/status-meta/Payment/attachments`,
      { file: PNG() }, { token });
    expect(denied.status).toBe(403);
  });
});
