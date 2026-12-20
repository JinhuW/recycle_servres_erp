// What a sale cost us. A fee is a payment: an RMB Flow entry of kind `fee`, or
// a share of a bank payment. It shows on the sell order and changes nothing
// else there, and a bank payment is either linked or filed as fees, not both.
import { beforeEach, describe, expect, it } from 'vitest';
import { resetDb, getTestDb } from './helpers/db';
import { api, testEnv } from './helpers/app';
import { loginAs, ALEX, MARCUS } from './helpers/auth';
import { NOW, DAY, fakeProvider } from './helpers/bankProvider';
import { freeSellableLine } from './helpers/inventory';
import { createSellOrderOn } from './helpers/fixtures';
import { syncBankTransactions } from '../src/banktx/sync';

type Fees = {
  totalUsd: number;
  fees: {
    id: string; source: string; type: string; name: string | null; note: string | null; amountUsd: number; counts: boolean;
    entry: { amount: number; currency: string; paidBy: string } | null;
    payment: { paymentNo: number; amountUsd: number; othersUsd: number } | null;
  }[];
};
type Res = { id: string; error?: string };

let token: string;
let me: string;
let so: string;

async function createSO(): Promise<string> {
  const line = await freeSellableLine(token, 1);
  return createSellOrderOn(token, line.id, 'PN-1', 1, 90);
}

async function seedBank(): Promise<void> {
  await syncBankTransactions(testEnv, [fakeProvider('mercury', [
    { externalId: 'ups', amount: -190.75, counterparty: 'UPS', postedAt: new Date(NOW - 3 * DAY) },
    { externalId: 'other', amount: -30, counterparty: 'FedEx', postedAt: new Date(NOW - 2 * DAY) },
    { externalId: 'in', amount: 90, counterparty: 'Buyer', postedAt: new Date(NOW - 2 * DAY) },
  ])]);
}
const idOf = async (ext: string) =>
  (await getTestDb()`SELECT id FROM bank_transactions WHERE external_id = ${ext}`)[0].id as string;

const feesOf = async (id = so, t = token) => (await api<Fees>('GET', `/api/sell-orders/${id}/fees`, { token: t })).body;
const entry = (over: Record<string, unknown> = {}) => api<Res>('POST', '/api/accounting/entries', {
  token, body: {
    direction: 'out', kind: 'fee', amount: 710, currency: 'CNY', method: 'wechat', occurredOn: '2026-05-01',
    managerId: me, targetId: so, feeType: 'customs', note: 'Broker', ...over,
  },
});
const share = (txn: string, over: Record<string, unknown> = {}) => api<Res>('POST', `/api/bank-transactions/${txn}/fees`, {
  token, body: { sellOrderId: so, feeType: 'shipping', amountUsd: 42.15, ...over },
});
const unlinked = async () => (await api<{ rows: { counterparty: string; feesUsd: number }[] }>(
  'GET', '/api/bank-transactions?status=unlinked&direction=out', { token })).body.rows.map((r) => r.counterparty).sort();

beforeEach(async () => {
  await resetDb();
  const s = await loginAs(ALEX);
  token = s.token;
  me = (await getTestDb()`SELECT id FROM users WHERE email = ${ALEX}`)[0].id as string;
  await getTestDb()`DELETE FROM fx_rates WHERE quote_currency = 'CNY'`;
  await getTestDb()`INSERT INTO fx_rates (base_currency, quote_currency, rate, effective_date, source)
                    VALUES ('USD', 'CNY', 7.1, '2026-04-30', 'manual')`;
  so = await createSO();
});

describe('a fee recorded in the RMB Flow', () => {
  it('shows on the order in dollars at its own day\'s rate, money back taken off', async () => {
    const a = await entry();
    expect(a.status, a.body.error).toBe(201);
    expect((await entry({ amount: 10, currency: 'USD', fxRate: 6.5, feeType: 'other', feeName: 'Storage' })).status).toBe(201);
    expect((await entry({ amount: 71, direction: 'in' })).status).toBe(201);
    const f = await feesOf();
    expect(f.totalUsd).toBe(100);
    expect(f.fees.map((x) => x.amountUsd).sort((x, y) => x - y)).toEqual([-10, 10, 100]);
    expect(f.fees.find((x) => x.id === a.body.id)).toMatchObject({
      source: 'rmb', type: 'customs', note: 'Broker', entry: { amount: 710, currency: 'CNY' }, payment: null,
    });
    expect((await api('POST', `/api/accounting/entries/${a.body.id}/void`, { token, body: { reason: 'x' } })).status).toBe(200);
    expect((await feesOf()).totalUsd).toBe(0);
  });

  it('needs a type, a name for Other, a sell order, and one that is not archived', async () => {
    expect((await entry({ feeType: undefined })).status).toBe(400);
    expect((await entry({ feeType: 'other' })).status).toBe(400);
    expect((await entry({ targetId: null })).status).toBe(400);
    expect((await entry({ targetId: 'SO-999999' })).status).toBe(404);
    await getTestDb()`UPDATE sell_orders SET archived_at = NOW() WHERE id = ${so}`;
    expect((await entry()).status).toBe(409);
  });

  it('is not a receipt: the order\'s received total and receiver leave it out, and it has no figure to miss', async () => {
    const { body: { id } } = await entry();
    const ledger = (await api<{ entries: unknown[]; net: number }>('GET', `/api/accounting/by-sell-order/${so}`, { token })).body;
    expect(ledger).toMatchObject({ entries: [], net: 0 });
    const head = (await api<{ order: { paymentReceiverName: string | null; total: number } }>('GET', `/api/sell-orders/${so}`, { token })).body.order;
    expect(head).toMatchObject({ paymentReceiverName: null, total: 90 });
    const row = (await api<{ rows: { id: string; mismatch: unknown; feeType: string }[] }>('GET', '/api/accounting/entries?kind=fee', { token }))
      .body.rows.find((r) => r.id === id)!;
    expect(row).toMatchObject({ mismatch: null, feeType: 'customs' });
  });

  it('takes an entry already on the book, and drops the type when it stops being a fee', async () => {
    const { body: { id } } = await entry({ kind: 'other', targetId: null, feeType: undefined });
    const made = await api<Res>('PATCH', `/api/accounting/entries/${id}`, {
      token, body: { kind: 'fee', targetId: so, feeType: 'shipping', onlyUnlinked: true } });
    expect(made.status, made.body.error).toBe(200);
    expect((await feesOf()).fees).toHaveLength(1);
    expect((await api('PATCH', `/api/accounting/entries/${id}`, { token, body: { kind: 'other' } })).status).toBe(200);
    expect((await feesOf()).fees).toHaveLength(0);
  });
});

describe('a bank payment filed as fees', () => {
  beforeEach(seedBank);

  it('splits over orders, refuses more than is left, and leaves the queue once covered', async () => {
    const ups = await idOf('ups');
    const b = await createSO();
    const first = await share(ups, { note: '2 boxes' });
    expect(first.status, first.body.error).toBe(201);
    expect(await unlinked()).toEqual(['FedEx', 'UPS']);
    const stats = (await api<{ unlinked: { count: number; amount: number } }>('GET', '/api/bank-transactions/stats?direction=out', { token })).body;
    expect(stats.unlinked).toEqual({ count: 2, amount: 178.6 });
    const over = await share(ups, { sellOrderId: b, amountUsd: 148.61 });
    expect(over.status).toBe(409);
    expect(over.body.error).toContain('$148.60');
    expect((await share(ups, { sellOrderId: b, amountUsd: 148.6 })).status).toBe(201);
    expect(await unlinked()).toEqual(['FedEx']);
    const f = await feesOf();
    expect(f).toMatchObject({ totalUsd: 42.15 });
    expect(f.fees[0]).toMatchObject({ source: 'bank', note: '2 boxes', payment: { amountUsd: 190.75, othersUsd: 148.6 } });

    const path = `/api/bank-transactions/fees/${first.body.id}`;
    expect((await api('PATCH', path, { token, body: { feeType: 'shipping', amountUsd: 42.16 } })).status).toBe(409);
    expect((await api('PATCH', path, { token, body: { feeType: 'packing', amountUsd: 40 } })).status).toBe(200);
    expect((await feesOf())).toMatchObject({ totalUsd: 40, fees: [{ type: 'packing', note: null }] });
    expect((await api('DELETE', path, { token })).status).toBe(200);
    expect((await feesOf()).fees).toEqual([]);
    const kinds = (await getTestDb()`SELECT kind FROM sell_order_events WHERE sell_order_id = ${so} AND kind LIKE 'fee%' ORDER BY created_at, id`)
      .map((e) => e.kind);
    expect(kinds).toEqual(['fee_linked', 'fee_edited', 'fee_unlinked']);
  });

  it('takes two orders racing for the last of a bill one at a time', async () => {
    const ups = await idOf('ups');
    const got = await Promise.all([share(ups, { amountUsd: 100 }), share(ups, { amountUsd: 100 })]);
    expect(got.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  it('is never linked, a transfer or money in as well', async () => {
    const ups = await idOf('ups');
    expect((await share(await idOf('in'))).status).toBe(400);
    expect((await share(ups)).status).toBe(201);
    const post = (p: string, body: unknown = {}) => api('POST', `/api/bank-transactions/${ups}/${p}`, { token, body });
    expect((await post('link', { sellOrderId: so })).status).toBe(409);
    expect((await post('mark-transfer')).status).toBe(400);
    expect((await api('POST', '/api/internal-transactions', { token, body: { title: 'x', txnIds: [ups] } })).status).toBe(400);
    // The rest of a bill may be no order's: Ignore closes it.
    expect((await post('ignore')).status).toBe(200);
    expect(await unlinked()).toEqual(['FedEx']);
    const other = await idOf('other');
    expect((await api('POST', `/api/bank-transactions/${other}/link`, { token, body: { sellOrderId: so } })).status).toBe(200);
    expect((await share(other, { amountUsd: 1 })).status).toBe(409);
  });

  it('follows its payment into another, and keeps the payment from shrinking under it', async () => {
    const [ups, other] = [await idOf('ups'), await idOf('other')];
    expect((await share(other, { amountUsd: 30 })).status).toBe(201);
    const no = Number((await getTestDb()`
      SELECT payment_no FROM bank_payments p JOIN bank_transactions t ON t.payment_id = p.id WHERE t.id = ${ups}`)[0].payment_no);
    const joined = await api<Res>('POST', `/api/bank-transactions/${other}/join`, { token, body: { paymentNo: no } });
    expect(joined.status, joined.body.error).toBe(200);
    expect((await feesOf()).fees[0].payment).toMatchObject({ paymentNo: no, amountUsd: 220.75 });
    expect((await share(ups, { amountUsd: 190 })).status).toBe(201);
    expect((await api('POST', `/api/bank-transactions/${other}/leave`, { token })).status).toBe(400);
  });

  it('stops counting when the payment is reversed', async () => {
    const ups = await idOf('ups');
    await share(ups);
    await getTestDb()`UPDATE bank_transactions SET settle_status = 'reversed' WHERE id = ${ups}`;
    expect(await feesOf()).toMatchObject({ totalUsd: 0, fees: [{ counts: false }] });
  });

  it('sums both kinds in the list, and a purchaser can write neither', async () => {
    await share(await idOf('ups'));
    await entry();
    const rows = (await api<{ rows: { id: string; feesUsd: number; total: number }[] }>('GET', '/api/sell-orders', { token })).body.rows;
    expect(rows.find((r) => r.id === so)).toMatchObject({ feesUsd: 142.15, total: 90 });
    const marcus = (await loginAs(MARCUS)).token;
    expect((await api('POST', `/api/bank-transactions/${await idOf('other')}/fees`, {
      token: marcus, body: { sellOrderId: so, feeType: 'shipping', amountUsd: 1 } })).status).toBe(403);
  });
});
