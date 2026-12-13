import { describe, it, expect, beforeEach } from 'vitest';
import { resetDb, getTestDb } from './helpers/db';
import { api, testEnv } from './helpers/app';
import { loginAs, ALEX } from './helpers/auth';
import { NOW, DAY, fakeProvider } from './helpers/bankProvider';
import { syncBankTransactions } from '../src/banktx/sync';
import { formatPaymentNo, formatTxnNo, parsePaymentNo, parseTxnNo } from '@recycle-erp/shared';

const TXN_A = '7AB12345CD678901E';

type Leg = { id: string; txnNo: number; source: string; amount: number; passthrough: boolean };
type Row = {
  id: string;
  paymentNo: number;
  source: string;
  amount: number;
  orderId: string | null;
  legs: Leg[];
};

// A PayPal charge and the Mercury pull that funded it (auto-paired), a wire,
// and a payment made from the PayPal balance.
async function seed(): Promise<void> {
  await syncBankTransactions(testEnv, [
    fakeProvider('paypal', [
      { externalId: TXN_A, amount: -1240, counterparty: "John's Servers", postedAt: new Date(NOW - 3 * DAY) },
      { externalId: '9PP00000AA000000B', amount: -75, counterparty: 'Balance-funded', postedAt: new Date(NOW - 4 * DAY) },
    ]),
    fakeProvider('mercury', [
      { externalId: 'm-settle', amount: -1240, paypalTxnId: TXN_A, postedAt: new Date(NOW - 2 * DAY) },
      { externalId: 'm-wire', amount: -560, counterparty: 'Reddit Seller', postedAt: new Date(NOW - 5 * DAY) },
    ]),
  ]);
}

async function leg(externalId: string): Promise<{ id: string; txnNo: number; paymentNo: number }> {
  const [r] = await getTestDb()`
    SELECT bt.id, bt.txn_no, bp.payment_no FROM bank_transactions bt
    JOIN bank_payments bp ON bp.id = bt.payment_id
    WHERE bt.external_id = ${externalId}`;
  return { id: r.id as string, txnNo: Number(r.txn_no), paymentNo: Number(r.payment_no) };
}

async function list(token: string, query = '?status=all'): Promise<Row[]> {
  const r = await api<{ rows: Row[] }>('GET', `/api/bank-transactions${query}`, { token });
  expect(r.status).toBe(200);
  return r.body.rows;
}

async function createPO(token: string): Promise<string> {
  const r = await api<{ id: string }>('POST', '/api/orders', {
    token,
    body: { category: 'RAM', lines: [{ category: 'RAM', qty: 1, unitCost: 10, condition: 'New' }] },
  });
  expect(r.status).toBe(201);
  return r.body.id;
}

async function createPOAt(token: string, unitCost: number): Promise<string> {
  const r = await api<{ id: string }>('POST', '/api/orders', {
    token,
    body: { category: 'RAM', lines: [{ category: 'RAM', qty: 1, unitCost, condition: 'New' }] },
  });
  expect(r.status).toBe(201);
  return r.body.id;
}

async function manual(externalId: string): Promise<{ passthroughManual: boolean | null; noAutoLink: boolean }> {
  const [r] = await getTestDb()`
    SELECT passthrough_manual, no_auto_link FROM bank_transactions WHERE external_id = ${externalId}`;
  return { passthroughManual: r.passthrough_manual as boolean | null, noAutoLink: r.no_auto_link as boolean };
}

async function linkedPaid(token: string, orderId: string): Promise<number | null> {
  const r = await api<{ order: { linkedPaid: number | null } }>('GET', `/api/orders/${orderId}`, { token });
  return r.body.order.linkedPaid;
}

describe('payments and their transactions', () => {
  beforeEach(async () => { await resetDb(); });

  it('parses and formats PAY and TX numbers', () => {
    expect(formatPaymentNo(42)).toBe('PAY-42');
    expect(formatTxnNo(42)).toBe('TX-42');
    expect(parsePaymentNo('PAY-42')).toBe(42);
    expect(parsePaymentNo('pay42')).toBe(42);
    expect(parseTxnNo('TX-42')).toBe(42);
    expect(parseTxnNo(' 42 ')).toBe(42);
    expect(parsePaymentNo('TX-42')).toBeNull();
    expect(parseTxnNo('PAY-0')).toBeNull();
    expect(parseTxnNo('9'.repeat(20))).toBeNull();
  });

  it('every transaction gets a number and a payment, and a re-sync uses up neither', async () => {
    await seed();
    const db = getTestDb();
    const before = await db`SELECT external_id, txn_no, payment_id FROM bank_transactions`;
    expect(before.every((r) => r.txn_no !== null && r.payment_id !== null)).toBe(true);
    expect(new Set(before.map((r) => r.txn_no)).size).toBe(4);
    const [{ n: paymentsBefore }] = await db`SELECT COUNT(*)::int AS n FROM bank_payments`;

    await seed();
    await syncBankTransactions(testEnv, [
      fakeProvider('mercury', [
        { externalId: 'm-new', amount: -10, counterparty: 'Someone', postedAt: new Date(NOW - DAY) },
      ]),
    ]);
    const after = await db`SELECT external_id, txn_no FROM bank_transactions`;
    for (const b of before) {
      expect(after.find((a) => a.external_id === b.external_id)!.txn_no).toBe(b.txn_no);
    }
    const max = Math.max(...before.map((r) => Number(r.txn_no)));
    expect(Number(after.find((a) => a.external_id === 'm-new')!.txn_no)).toBe(max + 1);
    const [{ n: paymentsAfter }] = await db`SELECT COUNT(*)::int AS n FROM bank_payments`;
    expect(paymentsAfter).toBe(paymentsBefore + 1);
  });

  it('a paired PayPal charge and Mercury pull are one payment; the pull is passthrough', async () => {
    await seed();
    const { token } = await loginAs(ALEX);
    const rows = await list(token);
    expect(rows).toHaveLength(3);
    const paired = rows.find((r) => r.source === 'paired')!;
    const pp = await leg(TXN_A);
    const m = await leg('m-settle');
    expect(pp.paymentNo).toBe(m.paymentNo);
    expect(paired.paymentNo).toBe(pp.paymentNo);
    // Counted once: the pull is the same money on its way through.
    expect(paired.amount).toBe(-1240);
    expect(paired.legs.find((l) => l.source === 'mercury')!.passthrough).toBe(true);
    expect(paired.legs.find((l) => l.source === 'paypal')!.passthrough).toBe(false);
  });

  it('a transaction joins a payment by its PAY number and counts toward its total and the PO', async () => {
    await seed();
    const { token } = await loginAs(ALEX);
    const po = await createPO(token);
    const pp = await leg(TXN_A);
    expect((await api('POST', `/api/bank-transactions/${pp.id}/link`, { token, body: { orderId: po } })).status).toBe(200);
    expect(await linkedPaid(token, po)).toBe(1240);

    const wire = await leg('m-wire');
    const joined = await api<{ paymentNo: number }>('POST', `/api/bank-transactions/${wire.id}/join`, {
      token, body: { paymentNo: formatPaymentNo(pp.paymentNo) },
    });
    expect(joined.status).toBe(200);
    expect(joined.body.paymentNo).toBe(pp.paymentNo);

    const rows = await list(token);
    expect(rows).toHaveLength(2);
    const payment = rows.find((r) => r.paymentNo === pp.paymentNo)!;
    expect(payment.legs).toHaveLength(3);
    expect(payment.amount).toBe(-1800);
    // The payment's link spread to the wire, and the PO's paid figure took it.
    expect(payment.orderId).toBe(po);
    expect(await linkedPaid(token, po)).toBe(1800);

    // The wire's old PAY number still finds where it went.
    const old = await list(token, `?paymentNo=${formatPaymentNo(wire.paymentNo)}`);
    expect(old.map((r) => r.paymentNo)).toEqual([pp.paymentNo]);

    // Marked passthrough, it stops counting; handed back to the rule, it counts again.
    const pt = await api<{ passthrough: boolean }>('POST', `/api/bank-transactions/${wire.id}/passthrough`, {
      token, body: { passthrough: true },
    });
    expect(pt.body.passthrough).toBe(true);
    expect((await list(token, `?paymentNo=${pp.paymentNo}`))[0].amount).toBe(-1240);
    expect(await linkedPaid(token, po)).toBe(1240);
    await api('POST', `/api/bank-transactions/${wire.id}/passthrough`, { token, body: { passthrough: null } });
    expect(await linkedPaid(token, po)).toBe(1800);

    // Leaving takes it out bare, into a payment of its own.
    const left = await api<{ paymentNo: number }>('POST', `/api/bank-transactions/${wire.id}/leave`, { token });
    expect(left.status).toBe(200);
    expect(left.body.paymentNo).not.toBe(pp.paymentNo);
    expect(await linkedPaid(token, po)).toBe(1240);
    const alone = await list(token, `?paymentNo=${left.body.paymentNo}`);
    expect(alone).toHaveLength(1);
    expect(alone[0].orderId).toBeNull();
    expect(alone[0].amount).toBe(-560);
  });

  it('join refuses what cannot be combined', async () => {
    await seed();
    const { token } = await loginAs(ALEX);
    const [poA, poB] = [await createPO(token), await createPO(token)];
    const pp = await leg(TXN_A);
    const wire = await leg('m-wire');
    await api('POST', `/api/bank-transactions/${pp.id}/link`, { token, body: { orderId: poA } });
    await api('POST', `/api/bank-transactions/${wire.id}/link`, { token, body: { orderId: poB } });
    const r = await api('POST', `/api/bank-transactions/${wire.id}/join`, {
      token, body: { paymentNo: pp.paymentNo },
    });
    expect(r.status).toBe(400);
    expect((await api('POST', `/api/bank-transactions/${wire.id}/join`, {
      token, body: { paymentNo: 'PAY-999999' },
    })).status).toBe(404);
    expect((await api('POST', `/api/bank-transactions/${wire.id}/join`, {
      token, body: { paymentNo: 'nope' },
    })).status).toBe(400);
    expect((await api('POST', `/api/bank-transactions/${wire.id}/leave`, { token })).status).toBe(400);
  });

  it('join-candidates offers only what /join accepts, and finds a TX number', async () => {
    await seed();
    const { token } = await loginAs(ALEX);
    const pp = await leg(TXN_A);
    const settle = await leg('m-settle');
    const wire = await leg('m-wire');
    const bal = await leg('9PP00000AA000000B');
    type Cand = { id: string; txnNo: number; paymentNo: number };
    const get = async (q = '') => {
      const r = await api<{ candidates: Cand[] }>('GET',
        `/api/bank-transactions/${pp.id}/join-candidates${q ? `?q=${encodeURIComponent(q)}` : ''}`, { token });
      expect(r.status).toBe(200);
      return r.body.candidates;
    };
    const near = await get();
    const ids = near.map(c => c.id);
    // Its own payment, the pair's other half included, is never offered.
    expect(ids).not.toContain(pp.id);
    expect(ids).not.toContain(settle.id);
    expect(ids).toEqual(expect.arrayContaining([wire.id, bal.id]));
    expect((await get(formatTxnNo(wire.txnNo))).map(c => c.id)).toEqual([wire.id]);
    expect((await get('560')).map(c => c.id)).toContain(wire.id);

    // A transaction linked to another PO would be refused, so it is not offered.
    const [poA, poB] = [await createPO(token), await createPO(token)];
    await api('POST', `/api/bank-transactions/${pp.id}/link`, { token, body: { orderId: poA } });
    await api('POST', `/api/bank-transactions/${wire.id}/link`, { token, body: { orderId: poB } });
    expect((await get()).map(c => c.id)).not.toContain(wire.id);

    // Every candidate offered joins.
    const offered = (await get()).find(c => c.id === bal.id)!;
    const joined = await api<{ paymentNo: number }>('POST', `/api/bank-transactions/${offered.id}/join`, {
      token, body: { paymentNo: pp.paymentNo },
    });
    expect(joined.status).toBe(200);
    expect(joined.body.paymentNo).toBe(pp.paymentNo);
  });

  it('ungrouping a pair takes the Mercury leg out into its own payment, counting again', async () => {
    await seed();
    const { token } = await loginAs(ALEX);
    const pp = await leg(TXN_A);
    expect((await api('POST', `/api/bank-transactions/${pp.id}/unpair`, { token })).status).toBe(200);
    const m = await leg('m-settle');
    expect(m.paymentNo).not.toBe(pp.paymentNo);
    const rows = await list(token, `?paymentNo=${m.paymentNo}`);
    expect(rows[0].legs.map((l) => l.passthrough)).toEqual([false]);
  });

  it('?txnNo and search find a payment by any of its transactions', async () => {
    await seed();
    const { token } = await loginAs(ALEX);
    const pp = await leg(TXN_A);
    const m = await leg('m-settle');
    for (const n of [pp.txnNo, m.txnNo]) {
      const rows = await list(token, `?txnNo=${formatTxnNo(n)}`);
      expect(rows.map((r) => r.paymentNo)).toEqual([pp.paymentNo]);
    }
    const byTx = await list(token, `?q=${encodeURIComponent(formatTxnNo(m.txnNo))}`);
    expect(byTx.map((r) => r.paymentNo)).toEqual([pp.paymentNo]);
    const byPay = await list(token, `?q=${encodeURIComponent(formatPaymentNo(pp.paymentNo))}`);
    expect(byPay.map((r) => r.paymentNo)).toEqual([pp.paymentNo]);
    expect((await api('GET', '/api/bank-transactions?txnNo=PO-1', { token })).status).toBe(400);
    expect((await api('GET', '/api/bank-transactions?paymentNo=PO-1', { token })).status).toBe(400);
  });

  it('a PO ledger lists each payment once, with its PAY number and total', async () => {
    await seed();
    const { token } = await loginAs(ALEX);
    const po = await createPO(token);
    const pp = await leg(TXN_A);
    await api('POST', `/api/bank-transactions/${pp.id}/link`, { token, body: { orderId: po } });
    const ledger = await api<{ payments: { paymentNo: number; amount: number }[]; net: number }>(
      'GET', `/api/bank-transactions/by-order/${po}`, { token });
    expect(ledger.body.payments).toEqual([expect.objectContaining({ paymentNo: pp.paymentNo, amount: -1240 })]);
    expect(ledger.body.net).toBe(-1240);
  });

  it('a pair left in two payments (by code from before payments) is put back together by the sync', async () => {
    await seed();
    const db = getTestDb();
    const m = await leg('m-settle');
    // What an old instance's pairing leaves behind: the pair, but no merge.
    await db`INSERT INTO bank_payments (id) VALUES (gen_random_uuid())`;
    await db`
      UPDATE bank_transactions
      SET payment_id = (SELECT id FROM bank_payments ORDER BY payment_no DESC LIMIT 1)
      WHERE id = ${m.id}`;
    expect((await leg('m-settle')).paymentNo).not.toBe((await leg(TXN_A)).paymentNo);
    await syncBankTransactions(testEnv, [fakeProvider('mercury', []), fakeProvider('paypal', [])]);
    expect((await leg('m-settle')).paymentNo).toBe((await leg(TXN_A)).paymentNo);
  });

  it('a linked pair whose PayPal half is classed a transfer still pays the PO', async () => {
    await seed();
    const { token } = await loginAs(ALEX);
    const po = await createPO(token);
    const pp = await leg(TXN_A);
    await api('POST', `/api/bank-transactions/${pp.id}/link`, { token, body: { orderId: po } });
    await getTestDb()`UPDATE bank_transactions SET category = 'transfer' WHERE id = ${pp.id}`;
    expect(await linkedPaid(token, po)).toBe(1240);
  });

  it('the tiles read a joined payment at its total', async () => {
    await seed();
    const { token } = await loginAs(ALEX);
    const before = await api<{ unlinked: { count: number; amount: number } }>(
      'GET', '/api/bank-transactions/stats?direction=out', { token });
    const lone = await leg('9PP00000AA000000B');
    const wire = await leg('m-wire');
    expect((await api('POST', `/api/bank-transactions/${wire.id}/join`, {
      token, body: { paymentNo: lone.paymentNo },
    })).status).toBe(200);
    const after = await api<{ unlinked: { count: number; amount: number } }>(
      'GET', '/api/bank-transactions/stats?direction=out', { token });
    expect(after.body.unlinked.count).toBe(before.body.unlinked.count - 1);
    expect(after.body.unlinked.amount).toBe(before.body.unlinked.amount);
  });

  it('a manager-joined PayPal + Mercury payment is not a pair and cannot be ungrouped', async () => {
    await seed();
    const { token } = await loginAs(ALEX);
    const lone = await leg('9PP00000AA000000B');
    const wire = await leg('m-wire');
    await api('POST', `/api/bank-transactions/${wire.id}/join`, { token, body: { paymentNo: lone.paymentNo } });
    const [row] = await list(token, `?paymentNo=${lone.paymentNo}`);
    expect(row.amount).toBe(-635);
    expect((await api('POST', `/api/bank-transactions/${lone.id}/unpair`, { token })).status).toBe(400);
  });

  it('a row inserted outside the sync is numbered and filed too', async () => {
    const db = getTestDb();
    const [acct] = await db`
      INSERT INTO bank_accounts (source, external_id, name) VALUES ('mercury', 'acct-x', 'X')
      RETURNING id`;
    await db`
      INSERT INTO bank_transactions (source, external_id, account_id, posted_at, amount, raw)
      VALUES ('mercury', 'direct-1', ${acct.id}, NOW(), -5, '{}'::jsonb),
             ('mercury', 'direct-2', ${acct.id}, NOW(), -6, '{}'::jsonb)`;
    const rows = await db`
      SELECT txn_no, payment_id FROM bank_transactions WHERE external_id LIKE 'direct-%'`;
    expect(rows.every((r) => r.txn_no !== null && r.payment_id !== null)).toBe(true);
    expect(new Set(rows.map((r) => r.payment_id)).size).toBe(2);
  });

  it('a transfer joined into a linked payment stays passthrough, and counts no more once it leaves', async () => {
    await seed();
    await syncBankTransactions(testEnv, [fakeProvider('mercury', [
      { externalId: 'm-xfer', amount: -300, category: 'transfer', description: 'To savings', postedAt: new Date(NOW - 2 * DAY) },
    ])]);
    const { token } = await loginAs(ALEX);
    const po = await createPO(token);
    const pp = await leg(TXN_A);
    await api('POST', `/api/bank-transactions/${pp.id}/link`, { token, body: { orderId: po } });
    const xfer = await leg('m-xfer');
    expect((await api('POST', `/api/bank-transactions/${xfer.id}/join`, {
      token, body: { paymentNo: pp.paymentNo },
    })).status).toBe(200);
    // The link spread onto the transfer, and still it pays nothing.
    const [row] = await list(token, `?paymentNo=${pp.paymentNo}`);
    expect(row.legs).toHaveLength(3);
    expect(row.legs.find((l) => l.id === xfer.id)!.passthrough).toBe(true);
    expect(row.amount).toBe(-1240);
    expect(await linkedPaid(token, po)).toBe(1240);
    // Handed back to the rule, the rule still says passthrough.
    const back = await api<{ passthrough: boolean }>('POST', `/api/bank-transactions/${xfer.id}/passthrough`, {
      token, body: { passthrough: null },
    });
    expect(back.body.passthrough).toBe(true);

    expect((await api('POST', `/api/bank-transactions/${xfer.id}/leave`, { token })).status).toBe(200);
    expect((await manual('m-xfer')).passthroughManual).toBeNull();
    expect(await linkedPaid(token, po)).toBe(1240);
  });

  it('refuses a passthrough that leaves a payment with nothing counting', async () => {
    await seed();
    const { token } = await loginAs(ALEX);
    const wire = await leg('m-wire');
    const lone = await api<{ error: string }>('POST', `/api/bank-transactions/${wire.id}/passthrough`, {
      token, body: { passthrough: true },
    });
    expect(lone.status).toBe(400);
    expect((await manual('m-wire')).passthroughManual).toBeNull();
    // The pair's PayPal leg is all that counts; its pull already does not.
    const pp = await leg(TXN_A);
    expect((await api('POST', `/api/bank-transactions/${pp.id}/passthrough`, {
      token, body: { passthrough: true },
    })).status).toBe(400);
    // Beside another that counts, it may.
    const bal = await leg('9PP00000AA000000B');
    await api('POST', `/api/bank-transactions/${bal.id}/join`, { token, body: { paymentNo: wire.paymentNo } });
    expect((await api('POST', `/api/bank-transactions/${bal.id}/passthrough`, {
      token, body: { passthrough: true },
    })).status).toBe(200);
    expect((await api('POST', `/api/bank-transactions/${wire.id}/passthrough`, {
      token, body: { passthrough: true },
    })).status).toBe(400);
  });

  it('a payment with nothing counting reads the same on the PO as on the Payments page', async () => {
    await seed();
    const { token } = await loginAs(ALEX);
    const po = await createPO(token);
    const wire = await leg('m-wire');
    await api('POST', `/api/bank-transactions/${wire.id}/link`, { token, body: { orderId: po } });
    // What the drawer let a manager do before the guard came back.
    await getTestDb()`UPDATE bank_transactions SET passthrough_manual = TRUE WHERE id = ${wire.id}`;
    const [row] = await list(token, `?paymentNo=${wire.paymentNo}`);
    expect(row.amount).toBe(-560);
    expect(await linkedPaid(token, po)).toBe(560);
    const ledger = await api<{ net: number }>('GET', `/api/bank-transactions/by-order/${po}`, { token });
    expect(ledger.body.net).toBe(-560);
  });

  it('a transaction that moves to another payment leaves its passthrough verdict and its link behind', async () => {
    await seed();
    const { token } = await loginAs(ALEX);
    const po = await createPO(token);
    const wire = await leg('m-wire');
    const bal = await leg('9PP00000AA000000B');
    const pp = await leg(TXN_A);
    await api('POST', `/api/bank-transactions/${bal.id}/join`, { token, body: { paymentNo: wire.paymentNo } });
    await api('POST', `/api/bank-transactions/${wire.id}/link`, { token, body: { orderId: po } });
    await api('POST', `/api/bank-transactions/${bal.id}/passthrough`, { token, body: { passthrough: true } });
    expect((await manual('9PP00000AA000000B')).passthroughManual).toBe(true);

    // Part of a linked payment joins another: bare, and tombstoned against
    // autoLink handing the payment it joined to the old order.
    expect((await api('POST', `/api/bank-transactions/${bal.id}/join`, {
      token, body: { paymentNo: pp.paymentNo },
    })).status).toBe(200);
    expect(await manual('9PP00000AA000000B')).toEqual({ passthroughManual: null, noAutoLink: true });

    await api('POST', `/api/bank-transactions/${bal.id}/passthrough`, { token, body: { passthrough: true } });
    expect((await api('POST', `/api/bank-transactions/${bal.id}/leave`, { token })).status).toBe(200);
    expect((await manual('9PP00000AA000000B')).passthroughManual).toBeNull();

    // Ungrouping a pair frees its pull of the verdict too.
    await api('POST', `/api/bank-transactions/${(await leg('m-settle')).id}/passthrough`, {
      token, body: { passthrough: false },
    });
    await api('POST', `/api/bank-transactions/${pp.id}/passthrough`, { token, body: { passthrough: true } });
    expect((await api('POST', `/api/bank-transactions/${pp.id}/unpair`, { token })).status).toBe(200);
    expect((await manual('m-settle')).passthroughManual).toBeNull();
  });

  it('the sync pairs a transaction a manager put into a payment only by its PayPal id', async () => {
    await seed();
    await syncBankTransactions(testEnv, [fakeProvider('paypal', [
      { externalId: 'PPJOINED000000001', amount: -300, counterparty: 'Seller', postedAt: new Date(NOW - 2 * DAY) },
      { externalId: 'PPJOINED000000002', amount: -45, counterparty: 'Other', postedAt: new Date(NOW - 2 * DAY) },
    ])]);
    const { token } = await loginAs(ALEX);
    const po = await createPO(token);
    const wire = await leg('m-wire');
    for (const id of ['PPJOINED000000001', 'PPJOINED000000002']) {
      await api('POST', `/api/bank-transactions/${(await leg(id)).id}/join`, { token, body: { paymentNo: wire.paymentNo } });
    }
    await api('POST', `/api/bank-transactions/${wire.id}/link`, { token, body: { orderId: po } });
    expect(await linkedPaid(token, po)).toBe(905);

    await syncBankTransactions(testEnv, [fakeProvider('mercury', [
      // The pull that names the charge: the same money, so it joins as passthrough.
      { externalId: 'm-late', amount: -300, paypalTxnId: 'PPJOINED000000001', postedAt: new Date(NOW - DAY) },
      // Only the amount and date agree: not the manager's to be handed.
      { externalId: 'm-card', amount: -45, description: 'PAYPAL *OTHER', postedAt: new Date(NOW - DAY) },
    ])]);
    expect((await leg('m-late')).paymentNo).toBe(wire.paymentNo);
    const card = await leg('m-card');
    expect(card.paymentNo).not.toBe(wire.paymentNo);
    const [r] = await getTestDb()`SELECT order_id, pair_id FROM bank_transactions WHERE id = ${card.id}`;
    expect(r).toEqual({ order_id: null, pair_id: null });
    expect(await linkedPaid(token, po)).toBe(905);
  });

  it('the match filter and the Suggested tile read a joined payment at its total', async () => {
    await seed();
    const { token } = await loginAs(ALEX);
    const lone = await leg('9PP00000AA000000B');
    const wire = await leg('m-wire');
    await createPOAt(token, 635);
    const suggested = async () => (await api<{ suggested: { count: number } }>(
      'GET', '/api/bank-transactions/stats', { token })).body.suggested.count;
    const before = await suggested();
    await api('POST', `/api/bank-transactions/${wire.id}/join`, { token, body: { paymentNo: lone.paymentNo } });
    const rows = await list(token, '?status=all&hasMatch=1');
    expect(rows.map((r) => r.paymentNo)).toContain(lone.paymentNo);
    // Two payments that matched nothing became one that matches the PO.
    expect(await suggested()).toBe(before + 1);
  });

  it('join refuses a PAY number too large to be one', async () => {
    await seed();
    const { token } = await loginAs(ALEX);
    const wire = await leg('m-wire');
    for (const paymentNo of [1e21, 2 ** 60, 1.5, -3]) {
      expect((await api('POST', `/api/bank-transactions/${wire.id}/join`, {
        token, body: { paymentNo },
      })).status).toBe(400);
    }
  });
});
