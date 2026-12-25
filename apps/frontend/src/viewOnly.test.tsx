import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { builtInAccess, type AccessKey } from '@recycle-erp/shared';
import { answerApi, controls, settle, settledReact, type Answers } from './testing/settled';
import type { User } from './lib/types';

const { auth, at } = vi.hoisted(() => ({
  auth: { user: null as User | null, loading: false, pendingRoleChoice: false, logout: () => undefined },
  at: { path: '/' },
}));
vi.mock('react', async (real) => settledReact(await real()));
vi.mock('./lib/auth', () => ({ useAuth: () => auth }));
vi.mock('./lib/preferences', () => ({ useSavePreference: () => vi.fn(), usePreference: (_k: string, v: unknown) => [v, vi.fn()] }));
const remembered = vi.hoisted(() => ({ 'desktop.internaltx.open': 'i1' }) as Record<string, unknown>);
vi.mock('./lib/listMemory', async (real) => {
  const { useState } = await import('react');
  return { ...await real<typeof import('./lib/listMemory')>(), usePersisted: (k: string, v: unknown) => useState(k in remembered ? remembered[k] : v) };
});
vi.mock('./lib/route', async (real) => ({ ...await real<typeof import('./lib/route')>(), useRoute: () => ({ path: at.path }) }));
vi.stubGlobal('navigator', { language: 'en-US' });
vi.stubGlobal('HTMLElement', class {});
const el = { setAttribute: () => undefined, classList: { contains: () => false, add: () => undefined, remove: () => undefined }, style: {} };
const listens = { addEventListener: () => undefined, removeEventListener: () => undefined };
vi.stubGlobal('document', { documentElement: el, body: el, activeElement: null, visibilityState: 'visible', querySelector: () => null, querySelectorAll: () => [], ...listens });
const dialogs: string[] = [];
vi.stubGlobal('window', {
  __showErrorDialog: (msg: string) => { dialogs.push(msg); },
  location: { hash: '', search: '', pathname: '/' }, matchMedia: () => ({ matches: false, ...listens }), ...listens,
  setTimeout: (...a: Parameters<typeof setTimeout>) => setTimeout(...a), clearTimeout: (id: number) => clearTimeout(id),
  history: { state: null, replaceState: (_s: unknown, _t: string, url?: string) => { if (url !== undefined) window.location.hash = url; } },
  setInterval: () => 0, clearInterval: () => undefined, scrollTo: () => undefined, dispatchEvent: () => true,
});

const { LangProvider } = await import('./lib/i18n');
const { api } = await import('./lib/api');
const { sellOrderStatuses } = await import('./lib/lookups');
const { DesktopTransfers } = await import('./pages/desktop/DesktopTransfers');
const { DesktopSellOrders } = await import('./pages/desktop/DesktopSellOrders');
const { DesktopAfterSales } = await import('./pages/desktop/DesktopAfterSales');
const { DesktopPayments } = await import('./pages/desktop/DesktopPayments');
const { PaymentIgnoreRules } = await import('./pages/desktop/PaymentIgnoreRules');
const { DesktopInternalTxns } = await import('./pages/desktop/DesktopInternalTxns');
const { DesktopAccounting } = await import('./pages/desktop/DesktopAccounting');
const { Accounting } = await import('./pages/Accounting');
const { DesktopInventory } = await import('./pages/desktop/DesktopInventory');
const { DesktopInventoryEdit } = await import('./pages/desktop/DesktopInventoryEdit');
const { Inventory } = await import('./pages/Inventory');
const { DesktopInventoryData } = await import('./pages/desktop/DesktopInventoryData');
const { DesktopActivity, activityLinkFor } = await import('./pages/desktop/DesktopActivity');
const { DesktopWebSubmissions } = await import('./pages/desktop/DesktopWebSubmissions');
const { FbChatsPage } = await import('./pages/desktop/leads/fbchat/FbChatsPage');
const { DesktopTracker } = await import('./pages/desktop/DesktopTracker');
const { DesktopWechat } = await import('./pages/desktop/DesktopWechat');
const { AccountDetail } = await import('./pages/desktop/leads/fbchat/AccountsTable');

const base: User = { id: 'u1', email: 'a@x.io', name: 'Alex', initials: 'A', role: 'purchaser', team: null, language: 'en' };
const custom = (...access: AccessKey[]): User => ({ ...base, access, viewAccess: access, roleId: 'acc', roleName: 'Accountant' });
const manager: User = { ...base, role: 'manager', access: [...builtInAccess('manager')], viewAccess: [...builtInAccess('manager')], roleId: 'manager', roleName: 'Manager' };


sellOrderStatuses.push(...(['Draft', 'Packing', 'Shipped', 'Awaiting payment', 'Done', 'Closed'] as const).map((id, position) => (
  { id, label: id, short: id, tone: 'muted', needsMeta: position > 1, position }
)));

const NOTE = 'View only. Ask a manager to make changes.';

type Case = {
  name: string;
  key: AccessKey;
  /** Held besides `key`. */
  also?: AccessKey[];
  path: string;
  page: () => JSX.Element;
  /** What the page may read with `key` alone. A viewer's call to anything else fails the test. */
  reads: Answers;
  /** What a manager's page asks for besides. */
  more?: Answers;
  /** A manager's controls, by what they say; a viewer has none of them. */
  writes: string[];
  /** What a viewer keeps. */
  keeps?: string[];
  /** Text a viewer must not read: facts not shown to them, or how to make a change. */
  unsaid?: string[];
  /** Text a viewer still reads. */
  says?: string[];
};

async function open(user: User, path: string, page: () => JSX.Element, answers: Answers) {
  auth.user = user;
  at.path = path;
  window.location.hash = '#' + path;
  dialogs.length = 0;
  const log = answerApi(api, answers);
  const html = (await settle(() => renderToString(<LangProvider>{page()}</LangProvider>))).replace(/<!-- -->/g, '');
  const text = html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').replace(/&#x27;/g, "'").replace(/&amp;/g, '&');
  return { html, text, controls: controls(html), ...log };
}

const has = (list: string[], what: string) => list.some(c => c.includes(what));
const links = (html: string) => [...html.matchAll(/<a\b[^>]* href="([^"]*)"/g)].map(m => m[1]!);

function checks(c: Case) {
  describe(c.name, () => {
    it('tells a viewer so, with nothing that writes and no call it would be refused', async () => {
      const page = await open(custom(c.key, ...(c.also ?? [])), c.path, c.page, c.reads);
      expect(page.text.split(NOTE)).toHaveLength(2);
      for (const w of c.writes) expect(page.controls.filter(x => x.includes(w)), w).toEqual([]);
      for (const k of c.keeps ?? []) expect(has(page.controls, k), k).toBe(true);
      for (const u of c.unsaid ?? []) expect(page.text, u).not.toContain(u);
      for (const u of c.says ?? []) expect(page.text, u).toContain(u);
      expect(page.unanswered).toEqual([]);
      expect(page.sent.filter(s => s.method !== 'GET' && s.method !== 'POST (read)')).toEqual([]);
      expect(dialogs).toEqual([]);
    });

    it('keeps every control for a manager', async () => {
      const page = await open(manager, c.path, c.page, { ...c.reads, ...c.more });
      expect(page.text).not.toContain(NOTE);
      for (const w of c.writes) expect(has(page.controls, w), w).toBe(true);
      expect(page.unanswered).toEqual([]);
      expect(dialogs).toEqual([]);
    });
  });
}

const day = '2026-12-01T10:00:00Z';
const transfer = {
  id: 'TO-1', from_warehouse_id: 'a', from_short: 'A', to_warehouse_id: 'b', to_short: 'B', note: null, status: 'Pending',
  created_at: day, received_at: null, created_by_name: 'Al', item_count: 1, unit_count: 1, lines: [],
};

it('lets whoever holds Transfers confirm one arrived, and leaves undoing it to a manager', async () => {
  const reads = { '/api/inventory/transfer-orders': { orders: [transfer, { ...transfer, id: 'TO-2', status: 'Received' }] } };
  const at = (user: User) => open(user, '/transfers', () => <DesktopTransfers />, reads);
  const staff = await at(custom('transfers.view'));
  expect(staff.text).not.toContain(NOTE);
  for (const c of ['Confirm received', 'Pending', 'Print manifest', 'Export CSV']) expect(has(staff.controls, c), c).toBe(true);
  for (const c of ['Discard', 'Re-open']) expect(has(staff.controls, c), c).toBe(false);
  expect(staff.unanswered).toEqual([]);
  const all = await at(manager);
  for (const c of ['Confirm received', 'Discard', 'Re-open']) expect(has(all.controls, c), c).toBe(true);
});

const customer = { id: 'c1', name: 'Northwind', short: 'NW', region: 'US' };
const soRow = {
  id: 'SO-1', status: 'Shipped', notes: null, createdAt: day, updatedAt: day, archivedAt: null, currency: 'USD', customer,
  paymentReceiverName: null, lineCount: 1, qty: 2, subtotal: 20, total: 20, nativeTotal: 20, adjusted: false,
};
const soLine = {
  id: 'l1', no: 1, category: 'RAM', label: 'Samsung 32GB', sub: null, partNumber: 'M393', qty: 2, unitPrice: 10, nativeUnitPrice: 10,
  condition: 'Used', warehouse: 'LA1', packWarehouse: 'LA1', lineTotal: 20, position: 0, inventoryId: 'lot1', warehouseId: 'w1',
  sourceOrderId: 'PO-9', sourceLineNo: 3, maxQty: 2,
};
const evidence = (note: string | null = null) => ({ note, when: null, attachments: [] });
const file = { id: 'f1', filename: 'invoice.pdf', size: 10, mime: 'application/pdf', url: 'https://x/f', uploadedAt: day, uploadedBy: 'Al' };
const soDetail = {
  ...soRow, notes: 'Leave at dock', closeReasonId: null, createdBy: 'u9', fxRateToUsd: 1, fxSource: 'x', lines: [soLine],
  nativeSubtotal: 20, priceAdjustment: null, attachments: [file],
  statusMeta: { Shipped: evidence('UPS 1Z9'), 'Awaiting payment': evidence(), Done: evidence() },
  signoff: { managers: [{ id: 'u1', name: 'Alex', required: true, signedAt: null, stale: false }], complete: false, fingerprint: 'x' },
};
const soReads = (order: object) => ({
  '/api/sell-orders/SO-1/fees': {
    totalUsd: 12.5, fees: [{
      id: 'f1', source: 'bank', type: 'shipping', name: null, note: 'Two boxes', amountUsd: 12.5, counts: true, entry: null, payment: null,
    }],
  },
  '/api/sell-orders/SO-1': { order }, '/api/sell-orders/SO-1/events': { events: [] },
});
const ledger = { entries: [], net: 0, fx: { rate: 7.1 }, target: { id: 'SO-1', currency: 'USD', amount: 20, amountCny: 142 } };
const soMore = {
  '/api/sell-orders/SO-1/pack': { lines: [] }, '/api/customers': { items: [customer] }, '/api/after-sales/by-order': { cases: [] },
  '/api/bank-transactions/by-sell-order': { payments: [], net: 0 }, '/api/accounting/by-sell-order': ledger,
  '/api/actions/by-record': { items: [] }, '/api/sell-orders/SO-1/price-template': {},
};
const SellOrders = () => <DesktopSellOrders onNewFromInventory={() => undefined} />;

checks({
  name: 'Sell orders', key: 'sellorders.view', path: '/sell-orders', page: SellOrders,
  reads: { '/api/sell-orders': { rows: [soRow], nextCursor: null }, '/api/sell-orders/stats': { byStatus: {} } },
  writes: ['New from inventory'], keeps: ['Export', 'Closed'], says: ['SO-1'], unsaid: ['Payment receiver', 'advance status'],
});
checks({
  name: 'An open sell order', key: 'sellorders.view', path: '/sell-orders/SO-1', page: SellOrders, reads: soReads(soDetail), more: soMore,
  // Shipped: the products and prices sit behind Amend, which is itself a write.
  writes: ['Record fee', 'Link payment', 'After-sales', 'Pack', 'Discard', 'Amend', 'Sign off', 'Awaiting payment', 'Tracking number'],
  keeps: ['Download', 'Combined'],
  says: ['Net after fees', '12.50', 'Two boxes', 'Shipped', 'Awaiting payment', 'UPS 1Z9', 'Leave at dock', 'invoice.pdf', 'From PO-9'],
  unsaid: ['Payment receiver', 'RMB Flow', 'After-sales cases', 'Editing replaces', 'Remove'],
});
checks({
  name: 'A packing sell order', key: 'sellorders.view', path: '/sell-orders/SO-1', page: SellOrders,
  reads: soReads({ ...soDetail, status: 'Packing' }), more: soMore, writes: ['Add inventory', 'Adjust total', 'input: number'],
});
checks({
  name: 'A finished sell order', key: 'sellorders.view', path: '/sell-orders/SO-1', page: SellOrders,
  reads: soReads({ ...soDetail, status: 'Done' }), more: soMore, writes: ['Archive', 'Reopen', 'After-sales', 'Tracking number'],
});

const asRow = {
  id: 'AS-1', status: 'Open', resolution: 'refund', issue: 'Two sticks dead', amount: 12, currency: 'USD', createdAt: day, updatedAt: day,
  closedAt: null, sellOrder: { id: 'SO-1', status: 'Done', currency: 'USD' }, customer, assignee: { id: 'u9', name: 'Sofia' }, lineCount: 1, qty: 2,
};
const asCase = {
  ...asRow, createdBy: null, allowedTo: ['In progress', 'Cancelled'],
  lines: [{ id: 'x', sellOrderLineId: 'l1', label: 'Samsung 32GB', partNumber: 'M393', qty: 2, unitPrice: 10 }],
  events: [{ id: 'e', kind: 'note', from: null, to: null, note: 'Asked for photos', detail: {}, at: day, actor: null }],
};
const AfterSales = () => <DesktopAfterSales />;

checks({
  name: 'After-sales', key: 'aftersales.view', path: '/after-sales', page: AfterSales,
  reads: { '/api/after-sales?': { rows: [asRow], nextCursor: null }, '/api/after-sales/summary': { byStatus: {} } },
  writes: ['New case'], keeps: ['Open'], says: ['AS-1', 'SO-1'],
});
checks({
  name: 'An open after-sales case', key: 'aftersales.view', path: '/after-sales/AS-1', page: AfterSales,
  reads: { '/api/after-sales/AS-1': { case: asCase }, '/api/members/names': { items: [] } },
  more: { '/api/accounting/by-after-sales': ledger, '/api/actions/by-record': { items: [] } },
  writes: ['Start', 'Cancel', 'Save', 'Add note', 'textarea', 'select'],
  says: ['Two sticks dead', 'Sofia', '$12', 'Asked for photos'], unsaid: ['RMB Flow'],
});
checks({
  name: 'A closed after-sales case', key: 'aftersales.view', path: '/after-sales/AS-1', page: AfterSales,
  reads: { '/api/after-sales/AS-1': { case: { ...asCase, status: 'Resolved', allowedTo: ['Open'] } }, '/api/members/names': { items: [] } },
  more: { '/api/accounting/by-after-sales': ledger, '/api/actions/by-record': { items: [] } },
  writes: ['Reopen', 'Add note'], unsaid: ['Reopen it'],
});

describe("another tab's data on a sell order", () => {
  const entry = {
    id: 'AC-1', kind: 'sale', direction: 'in', amount: 70, amountCny: 70, currency: 'CNY', method: 'alipay',
    occurredOn: '2026-12-01', manager: { id: 'u9', name: 'Sofia' },
  };
  const blocks = { ...soReads({ ...soDetail, status: 'Done', paymentReceiverName: 'Sofia' }), ...soMore,
    '/api/accounting/by-sell-order': { ...ledger, entries: [entry], net: 70 },
    '/api/bank-transactions/by-sell-order': { payments: [{ id: 'p', source: 'mercury', postedAt: day, amount: 20, counterparty: 'ACME PAY', linkKind: 'payment', linkAuto: false }], net: 20 } };
  it('is shown, and asked for, only with that tab', async () => {
    const one = async (...keys: AccessKey[]) => open(custom('sellorders.view', ...keys), '/sell-orders/SO-1', SellOrders, blocks);
    const asked = (p: { sent: { path: string }[] }, path: string) => p.sent.some(s => s.path.startsWith(path));
    const none = await one();
    expect(none.text).not.toContain('Sofia');
    const pay = await one('payments.view');
    expect(pay.text).toContain('ACME PAY');
    expect(asked(pay, '/api/accounting')).toBe(false);
    const rmb = await one('rmb.view');
    expect(rmb.text).toContain('Sofia');
    expect(rmb.text).toContain('RMB Flow');
    expect(rmb.text).not.toContain('Business Account');
    for (const p of [pay, rmb]) expect(has(p.controls, 'Link existing')).toBe(false);
    expect(has(rmb.controls, 'Record')).toBe(false);
    expect(asked(rmb, '/api/bank-transactions')).toBe(false);
    const after = await one('aftersales.view');
    expect(after.text).toContain('After-sales cases');
    const cards = await one('actions.view');
    expect(asked(cards, '/api/actions/by-record')).toBe(true);
    expect(has(cards.controls, 'New')).toBe(false);
  });
  it('puts both kinds of payment on one card, and says none only when both are known', async () => {
    const at = (answers: Answers) => open(manager, '/sell-orders/SO-1', SellOrders, answers);
    const both = await at({ ...blocks, ...soReads({ ...soDetail, paymentReceiverName: 'Sofia', paidToBusiness: true }) });
    expect(both.text).toContain('ACME PAY');
    expect(both.text).toContain('Sofia · Alipay');
    expect(both.text).not.toContain('No payment linked');
    for (const c of ['RMB Flow', 'Business Account', 'Record receipt', 'Link existing']) expect(has(both.controls, c), c).toBe(true);

    const none = await at({ ...soReads(soDetail), ...soMore });
    expect(none.text).toContain('No payment linked to this order yet.');
    const { '/api/bank-transactions/by-sell-order': _, ...unread } = soMore;
    expect((await at({ ...soReads(soDetail), ...unread })).text).not.toContain('No payment linked');

    const closed = await at({ ...soReads({ ...soDetail, status: 'Closed' }), ...soMore });
    expect(has(closed.controls, 'Business Account')).toBe(false);
    expect(has(closed.controls, 'Record receipt')).toBe(true);
  });
  it('names who was paid on the Payment card alone', async () => {
    const paid = { ...soDetail, paymentReceiverName: 'Sofia', paidToBusiness: true };
    for (const status of ['Shipped', 'Done']) {
      const page = await open(manager, '/sell-orders/SO-1', SellOrders, { ...blocks, ...soReads({ ...paid, status }) });
      expect(page.text).toContain('Sofia · Alipay');
      expect(page.text).not.toContain('Payment receiver');
      expect(page.text).not.toContain('Sofia, Business Account');
    }
    const list = await open(manager, '/sell-orders', SellOrders, {
      '/api/sell-orders': { rows: [{ ...soRow, paymentReceiverName: 'Sofia' }], nextCursor: null }, '/api/sell-orders/stats': { byStatus: {} },
    });
    expect(list.text).toContain('SO-1');
    expect(list.text).not.toContain('Payment receiver');
    expect(list.text).not.toContain('Sofia');
  });
  it('links only to what the reader can open', async () => {
    const so = links((await open(custom('sellorders.view', 'orders.view'), '/sell-orders/SO-1', SellOrders, blocks)).html);
    expect(so.filter(h => h.includes('purchase-orders'))).toEqual([]);
    const list = { '/api/after-sales?': { rows: [asRow], nextCursor: null }, '/api/after-sales/summary': { byStatus: {} } };
    const to = (html: string) => links(html).filter(h => h.includes('/sell-orders/'));
    expect(to((await open(custom('aftersales.view'), '/after-sales', AfterSales, list)).html)).toEqual([]);
    expect(to((await open(custom('aftersales.view', 'sellorders.view'), '/after-sales', AfterSales, list)).html)).toHaveLength(1);
  });
});

const leg = { id: 'b1', txnNo: 1, passthrough: false, passthroughManual: true, source: 'mercury', externalId: 'm1', postedAt: day, amount: -50, counterparty: 'ACME', description: null, paypalTxnId: null };
const payment = {
  ...leg, paymentNo: 7, legs: [leg, { ...leg, id: 'b2', txnNo: 2, amount: -5 }], match: null, pairCandidate: null, orderId: null, orderCost: null,
  sellOrderId: null, linkKind: null, linkAuto: false, linkedAt: null, linkedByName: null, ignored: false, category: 'external', settleStatus: 'settled',
  internalTxn: null, assignee: null, note: { text: 'Rent for May', at: day, byName: 'Sofia' }, currency: 'USD',
};
const onPo = { ...payment, id: 'b3', paymentNo: 8, orderId: 'PO-9', orderCost: 55, linkKind: 'payment', linkedByName: 'Sofia', linkedAt: day };
const onSo = { ...payment, id: 'b4', paymentNo: 9, sellOrderId: 'SO-1', sellOrderTotal: null, linkKind: 'payment' };
const payStats = {
  unlinked: { count: 1, amount: 50 }, suggested: { count: 0 }, linked: { count: 2 }, refunds: { count: 0, amount: 0 }, ignored: { count: 0 },
  transfers: { count: 0 }, sources: [],
};
const payReads = { '/api/bank-transactions?': { rows: [payment, onPo, onSo], nextCursor: null }, '/api/bank-transactions/stats': payStats, '/api/members/names': { items: [] } };
const Payments = () => <DesktopPayments onToast={() => undefined} />;

checks({
  name: 'Payments', key: 'payments.view', path: '/payments', page: Payments, reads: payReads,
  writes: ['Sync now', 'Link…'], keeps: ['Ignore rules', 'Unlinked', 'Search'],
  says: ['PO-9', 'SO-1', 'PAY-7'], unsaid: ['Link each one'],
});
checks({
  name: 'An open payment', key: 'payments.view', path: '/payments/pay/PAY-7', page: Payments, reads: payReads,
  writes: ['Link…', 'Group with', 'Mark as transfer', 'Add to internal', 'Add transaction', 'Mark passthrough', 'Remove', 'textarea', 'Save note'],
  keeps: ['Copy link', 'Close'], says: ['Rent for May', 'Sofia'], unsaid: ['Assign to'],
});
it('links a payment to its orders only for someone who can open them', async () => {
  const to = async (...keys: AccessKey[]) => links((await open(custom('payments.view', ...keys), '/payments', Payments, payReads)).html).filter(h => /orders/.test(h));
  expect(await to()).toEqual([]);
  expect(await to('orders.view')).toEqual([]);
  expect(await to('sellorders.view')).toEqual(['#/sell-orders/SO-1']);
});

const rule = { id: 'r1', source: null, pattern: 'SHELL', label: 'Gas', createdAt: day, createdByName: 'Sofia', matched: 3 };
it('lists the ignore rules, and changes them only for a manager', async () => {
  const draw = (readOnly: boolean) => open(manager, '/payments', () => (
    <PaymentIgnoreRules readOnly={readOnly} onClose={() => undefined} onChanged={() => undefined} onToast={() => undefined} />
  ), { '/api/bank-transactions/ignore-rules': { rules: [rule] } });
  const [read, work] = [await draw(true), await draw(false)];
  expect(read.text).toContain('SHELL');
  expect(read.controls).toEqual(['button: Close', 'button: Close']);
  for (const w of ['Add rule', 'Edit', 'Delete', 'input']) expect(has(work.controls, w), w).toBe(true);
});

const record = { id: 'i1', title: 'Card top-up', note: 'Moved for the card', createdAt: day, createdByName: 'Sofia', memberCount: 1, totalIn: 0, totalOut: -5, net: -5 };
checks({
  name: 'Internal transactions', key: 'payments.view', path: '/payments/internal', page: () => <DesktopInternalTxns onToast={() => undefined} />,
  reads: {
    '/api/internal-transactions?': { rows: [record], nextCursor: null },
    '/api/internal-transactions/i1': { ...record, updatedAt: day, members: [{ id: 'b1', source: 'mercury', postedAt: day, amount: -5, counterparty: 'ACME', description: null, legs: [] }] },
  },
  writes: ['New internal transaction', 'Save note', 'Remove', 'Add transaction', 'Delete record', 'textarea'],
  keeps: ['Search'], says: ['Card top-up', 'Moved for the card', 'ACME'],
});

const entry = {
  id: 'AC-1', direction: 'out', kind: 'sale', amount: 100, currency: 'CNY', fxRate: null, amountCny: 100, method: 'wechat', occurredOn: '2026-12-01',
  manager: { id: 'u9', name: 'Sofia' }, target: { type: 'so', id: 'SO-1' }, counterparty: 'Wei', reference: null, note: null, createdAt: day, updatedAt: day,
  createdBy: { id: 'u9', name: 'Sofia' }, voided: null,
  review: { state: 'open', version: 'v', author: { id: 'u9', name: 'Sofia' }, by: null, at: null, clearedAt: null, query: null },
};
const zero = { received: 0, paid: 0, count: 0 };
const book = {
  from: '2026-10-31', to: '2026-12-17', opening: 0, received: 0, paid: 100, closing: -100, managers: [{ id: 'u9', name: 'Sofia', balance: -100 }], first: '2026-12-01',
  byKind: { purchase: zero, commission: zero, sale: { ...zero, paid: 100 }, after_sales: zero, other: zero }, fx: { rate: 7.1, source: 'x', effectiveDate: '2026-12-01' },
  review: { entries: 3, reviewed: 1, changed: 0, queried: 0, forMe: 2, waitingOnOthers: 0, movedCny: 100, reviewedCny: 0, activeManagers: 2 },
};
const bookReads = {
  '/api/accounting/summary': book, '/api/accounting/entries?': { rows: [{ ...entry, balance: -100, record: null, mismatch: null }], nextCursor: null },
  '/api/accounting/entries/AC-1': { entry: { ...entry, targetFacts: null, events: [], attachments: [] } }, '/api/members/names': { items: [] },
};
const bookMore = { '/api/accounting/review/count': { forMe: 2, asked: 0 } };
const Book = () => <DesktopAccounting />;

checks({
  name: 'RMB Flow', key: 'rmb.view', path: '/accounting', page: Book, reads: bookReads, more: bookMore,
  writes: ['Record entry'], keeps: ['Received'], says: ['AC-1', 'SO-1'],
  unsaid: ['Review mode', 'Open review mode', 'record deleted', '2 for you', 'Change log'],
});
checks({
  name: 'An empty RMB Flow', key: 'rmb.view', path: '/accounting', page: Book,
  reads: { ...bookReads, '/api/accounting/entries?': { rows: [], nextCursor: null } }, more: bookMore, writes: ['Record entry'],
});
checks({
  name: 'An open RMB entry', key: 'rmb.view', path: '/accounting/AC-1', page: Book, reads: bookReads, more: bookMore,
  writes: ['Void', 'Edit', 'Mark reviewed', 'Query', 'input: file'], keeps: ['Close'], says: ['SO-1', 'Waiting for a review'],
  unsaid: ['record deleted', 'You review the entry', 'Screenshots'],
});
checks({
  name: 'RMB Flow on the phone', key: 'rmb.view', path: '/accounting', page: () => <Accounting showToast={() => undefined} />, reads: bookReads,
  writes: ['Record entry'], keeps: ['Received', 'Back'], says: ['SO-1'],
});
checks({
  name: 'An RMB entry on the phone', key: 'rmb.view', path: '/accounting/AC-1', page: () => <Accounting showToast={() => undefined} />, reads: bookReads,
  writes: ['Void', 'Edit', 'input: file'], keeps: ['Back'], says: ['SO-1'], unsaid: ['record deleted'],
});

const lot = {
  id: 'l1', category: 'RAM', brand: 'Samsung', capacity: '32GB', generation: 'DDR4', type: 'Server', classification: 'RDIMM', rank: '2Rx4', speed: '2666',
  interface: null, form_factor: null, description: null, item_type: null, part_number: 'M393A4K40', chip_number: null, short_code: null, serial_number: null,
  condition: 'Pulled', qty: 4, unit_cost: 20, sell_price: 45, status: 'Done', health: null, rpm: null, warehouse_id: 'w1', warehouse_short: 'DEN',
  warehouse_region: 'US', user_initials: 'MA', user_name: 'Marcus', created_at: day, order_id: 'PO-9', po_line_no: 1, image_url: null,
};
const product = {
  ...lot, key: 'g1', short_codes: [null], mixed_spec: false, qty_in_transit: 0, qty_in_stock: 4, qty_reviewing: 0, lot_count: 1, po_count: 1,
  unit_cost_min: 20, unit_cost_max: 20, unit_cost_avg: 20, warehouses: ['DEN'], submitters: ['MA'], lines: [lot],
};
const stockReads = {
  '/api/inventory?': { items: [lot], nextCursor: null }, '/api/warehouses': { items: [{ id: 'w1', short: 'DEN', region: 'US' }] },
  '/api/inventory/products?': { products: [product], facets: {}, warehouse_counts: { w1: 1 }, total: 1, sellable_ids: ['l1'] },
};
const Stock = () => <DesktopInventory onEditItem={() => undefined} />;
const picked = ['desktop.inventory.selected', 'desktop.inventory.selectedRows'];
const pickOne = () => { remembered[picked[0]!] = new Set(['l1']); remembered[picked[1]!] = new Map([['l1', lot]]); };

checks({
  name: 'Inventory', key: 'inventory.view', also: ['inventory_costs.view'], path: '/inventory', page: () => { pickOne(); return <Stock />; }, reads: stockReads,
  writes: ['Share', 'Send to eBay', 'Transfer', 'Add to sell order', 'Create sell order'],
  keeps: ['Export', 'Activity log', 'DEN', 'Columns', 'Clear'], says: ['Samsung', '$20.00'],
  unsaid: ['Pick items', 'only items you submitted', 'Hide', 'On eBay'],
});
it('filters inventory by orders and listings only for someone who sees them', async () => {
  const at = async (...keys: AccessKey[]) => (await open(custom('inventory.view', ...keys), '/inventory', Stock, stockReads)).text;
  expect(await at('sellorders.view')).toContain('Hide');
  expect(await at('ebay.view')).toContain('On eBay');
});

const lotReads = {
  '/api/inventory/l1': { item: { ...lot, sell_price: 45 }, events: [] }, '/api/inventory?q=': { items: [lot] },
  'POST /api/market/lookup': { items: {} }, '/api/market/parts': { items: [] },
};
const lotMore = {
  '/api/inventory/l1/ebay-listings': { items: [] }, '/api/inventory/l1/sell-orders': { items: [] },
  'POST /api/inventory/rows': { items: [{ ...lot, committed_qty: 0 }] }, '/api/actions/by-record': { items: [] },
};
const Lot = () => <DesktopInventoryEdit itemId="l1" onCancel={() => undefined} onSaved={() => undefined} />;
checks({
  name: 'An open inventory record', key: 'inventory.view', also: ['inventory_costs.view'], path: '/inventory/l1', page: Lot, reads: lotReads, more: lotMore,
  writes: ['Send to eBay', 'Save', 'Cancel', 'select', 'input', 'Archive', 'found'], keeps: ['Back', 'Pricing', 'Activity log'],
  says: ['RDIMM', 'M393A4K40', 'PO-9'], unsaid: ['Linked sell orders', 'No sell orders', 'eBay', 'Correct them here', 'Danger'],
});
// As the API answers someone without inventory_costs.view.
const bare = ({ unit_cost: _c, sell_price: _s, unit_cost_min: _i, unit_cost_max: _x, unit_cost_avg: _a, ...row }: Record<string, unknown>) => row;
const MONEY = /\$|unit cost|sell price|profit|margin|revenue|pricing/i;
it('shows a warehouse role stock without a figure or a column for one, and lets it transfer', async () => {
  const listReads = {
    ...stockReads, '/api/inventory?': { items: [bare(lot)], nextCursor: null },
    '/api/inventory/products?': { ...stockReads['/api/inventory/products?'], products: [{ ...bare(product), lines: [bare(lot)] }] },
  };
  pickOne();
  const list = await open(custom('inventory.view', 'transfers.view'), '/inventory', Stock, listReads);
  expect(list.text).toContain('Samsung');
  expect(list.text).not.toMatch(MONEY);
  expect(list.text).toContain('You can transfer stock between warehouses');
  expect(has(list.controls, 'Transfer')).toBe(true);
  for (const c of ['Create sell order', 'Add to sell order', 'Send to eBay', 'Share']) expect(has(list.controls, c), c).toBe(false);
  expect(list.unanswered).toEqual([]);

  const record = await open(custom('inventory.view', 'transfers.view'), '/inventory/l1', Lot, {
    '/api/inventory/l1': { item: bare(lot), events: [] }, '/api/inventory?q=': { items: [bare(lot)] }, '/api/market/parts': { items: [] },
  });
  expect(record.text).toContain('M393A4K40');
  expect(record.text).not.toMatch(MONEY);
  expect(record.unanswered).toEqual([]);

  pickOne();
  expect(has((await open(custom('inventory.view'), '/inventory', Stock, listReads)).controls, 'Transfer')).toBe(false);
});

it('shows an inventory record the cards of the tabs its reader holds, and asks for no others', async () => {
  const at = (...keys: AccessKey[]) => open(custom('inventory.view', ...keys), '/inventory/l1', Lot, { ...lotReads, ...lotMore });
  const sales = await at('sellorders.view');
  expect(sales.text).toContain('Linked sell orders');
  expect(sales.sent.some(s => s.path.includes('ebay'))).toBe(false);
  const desk = await at('ebay.view');
  expect(desk.text).toContain('eBay');
  expect(desk.sent.some(s => s.path.endsWith('/sell-orders'))).toBe(false);
  for (const p of [sales, desk]) expect(p.sent.filter(s => !s.method.startsWith('GET') && s.method !== 'POST (read)')).toEqual([]);
});

it('leaves a purchaser their own lots as they were, eBay or not', async () => {
  const purchaser = (...extra: AccessKey[]): User => {
    const access = [...builtInAccess('purchaser'), ...extra];
    return { ...base, access, viewAccess: access, roleId: 'purchaser', roleName: 'Purchaser' };
  };
  for (const user of [purchaser(), purchaser('ebay.view')]) {
    const list = await open(user, '/inventory', Stock, stockReads);
    expect(list.text).not.toContain(NOTE);
    expect(list.text).not.toContain('On eBay');
    expect(list.text).toContain('only items you submitted');
    const record = await open(user, '/inventory/l1', Lot, { ...lotReads, 'POST /api/inventory/rows': lotMore['POST /api/inventory/rows'], '/api/actions/by-record': { items: [] } });
    expect(record.text).not.toContain(NOTE);
    expect(record.text).toContain('Danger zone');
    expect(has(record.controls, 'input')).toBe(true);
    expect(links(record.html)).toContain('#/purchase-orders/PO-9');
    expect(record.unanswered).toEqual([]);
    expect(record.sent.some(s => s.path.includes('ebay') || s.path.endsWith('/sell-orders'))).toBe(false);
  }
});

it('tells each reader of the phone stock list why it is read only', async () => {
  const at = (user: User) => open(user, '/inventory', () => <Inventory />, stockReads);
  const viewer = await at(custom('inventory.view'));
  expect(viewer.text.split(NOTE)).toHaveLength(2);
  expect(viewer.text).not.toContain('cost & margin restricted');
  const own = await at(custom('orders.view'));
  expect(own.text).toContain('cost & margin restricted');
  expect(own.text).not.toContain(NOTE);
  const all = await at(manager);
  expect(all.text).not.toContain(NOTE);
  expect(all.text).not.toContain('restricted');
});

const totals = {
  lots: 1, units: 4, pos: 1, cost: 80, sell: 180, priced_cost: 80, unpriced_units: 0, uncosted_units: 0, age_days: 9,
  inbound_units: 0, inbound_cost: 0, sold_units: 0, sold_cost: 0,
};
const dataReads = {
  '/api/warehouses': { items: [{ id: 'w1', short: 'DEN', region: 'US' }] },
  '/api/inventory/data?': {
    groupBy: 'category', totals, ages: [{ key: '0-30', lots: 1, units: 4, cost: 80 }],
    groups: [{ key: 'RAM', label: 'RAM', lots: 1, units: 4, cost: 80, sell: 180, priced_cost: 80, unpriced_units: 0, age_days: 9 }], groupCount: 1,
    topLots: [{ id: 'l1', label: 'Samsung 32GB', category: 'RAM', part_number: 'M393A4K40', status: 'Done', order_id: 'PO-9', po_line_no: 1, warehouse: 'DEN', units: 4, unit_cost: 20, cost: 80, sell_price: 45, age_days: 9 }],
    purchasers: [],
  },
};
checks({
  name: 'Inventory data', key: 'inventory_data.view', path: '/inventory/data', page: () => <DesktopInventoryData />, reads: dataReads,
  writes: [], keeps: ['Category'], says: ['Samsung 32GB', 'PO-9'],
});
it('links the lots and orders on Inventory data only for someone who can open them', async () => {
  const at = async (...keys: AccessKey[]) => links((await open(custom('inventory_data.view', ...keys), '/inventory/data', () => <DesktopInventoryData />, dataReads)).html);
  expect(await at()).toEqual([]);
  expect(await at('inventory.view')).toEqual(['#/inventory/l1']);
});

const event = { id: 'e1', area: 'inv', createdAt: day, kind: 'created', action: 'created', targetRef: 'l1', targetLabel: 'Samsung', detail: {}, actor: { id: 'u9', name: 'Sofia', initials: 'SO' } };
const feed = { events: [event, { ...event, id: 'e2', area: 'so', targetRef: 'SO-1', targetLabel: 'SO-1' }], counts: { all: 2, inv: 1, so: 1 }, nextCursor: null };
const Log = () => <DesktopActivity />;
checks({
  name: 'Activity', key: 'activity.view', path: '/activity?area=acct', page: Log,
  reads: { '/api/activity?': feed, '/api/members/names': { items: [] } }, writes: [], keeps: ['All'],
});
it('offers the Activity areas and records its reader holds', async () => {
  const at = (...keys: AccessKey[]) => open(custom('activity.view', ...keys), '/activity?area=acct', Log, { '/api/activity?': feed, '/api/members/names': { items: [] } });
  const bare = await at();
  expect(has(bare.controls, 'Accounting')).toBe(false);
  expect(bare.sent.find(s => s.path.startsWith('/api/activity'))!.path).not.toContain('area=acct');
  const books = await at('rmb.view');
  expect(books.sent.find(s => s.path.startsWith('/api/activity'))!.path).toContain('area=acct');
  expect(has(books.controls, 'Accounting')).toBe(true);
});

it('links an Activity PO row for a role the server has limited to its own POs, and only where the PO page opens', () => {
  const at = (held: readonly AccessKey[]) =>
    [activityLinkFor(held, 'po', 'PO-9'), activityLinkFor(held, 'inv', 'l1'), activityLinkFor(held, 'so', 'SO-1')];
  expect(at(['activity.view', 'orders.view'])).toEqual(['#/purchase-orders/PO-9', null, null]);
  expect(at(['activity.view', 'orders.view', 'inventory.view'])).toEqual(['#/purchase-orders/PO-9', '#/inventory/l1', null]);
  expect(at(builtInAccess('manager'))).toEqual(['#/purchase-orders/PO-9', '#/inventory/l1', '#/sell-orders/SO-1']);
  // Without the PO page the row stays text, whatever the feed holds.
  expect(at(['activity.view'])).toEqual([null, null, null]);
});

const lead = {
  id: 'WS-1', site: 'ram4cash', kind: 'sell_lot', status: 'contacted', name: 'Dana', company: null, email: 'dana@example.com', phone: null, notes: null,
  source: null, payload: { email: 'dana@example.com', notes: null, source: 'web', handoff: 'ship', pickup_location: null, lines: [{ category: 'RAM', qty: 8, fields: { part_number: 'M393' } }] },
  orderId: 'PO-9', staffNote: 'Called twice', honeypot: null, handledBy: { id: 'u9', name: 'Sofia' }, photoCount: 0, createdAt: day, updatedAt: day, photos: [],
};
const counts = { new: 0, contacted: 1, converted: 0, archived: 0, spam: 0 };
const leadReads = {
  '/api/web-submissions?': { items: [lead], counts, nextCursor: null },
  '/api/web-submissions/WS-1': { submission: lead },
  '/api/web-submissions/WS-1/messages': {
    messages: [{ id: 'm1', direction: 'in', from: 'dana@example.com', to: 'buy@x', subject: 'Hi', body: 'Still selling', status: 'received', error: null, dmarc: null, attachmentNames: [], author: null, createdAt: day }],
    mail: { mode: 'smtp', address: 'buy@x', fromName: 'Recycle', threadSubject: 'Your lot', replySubject: 'Re: Your lot' },
  },
};
const Leads = () => <DesktopWebSubmissions />;
checks({
  name: 'Website leads', key: 'leads_website.view', path: '/leads/website', page: Leads, reads: leadReads,
  writes: [], keeps: ['Contacted', 'Search'], says: ['WS-1', 'Dana'],
});
checks({
  name: 'A website lead', key: 'leads_website.view', path: '/leads/website/WS-1', page: Leads, reads: leadReads, more: { '/api/actions/by-record': { items: [] } },
  writes: ['Reply', 'Open PO-9', 'select', 'textarea', 'Save', 'Send'], keeps: ['website leads'],
  says: ['Called twice', 'Still selling', 'PO-9', 'Contacted'], unsaid: ['first reply goes to'],
});

it('links a lead\'s customer to Settings only for someone who can open that section', async () => {
  const linked = { ...lead, customer: { id: 'c1', name: 'Dana Co' } };
  const reads = { ...leadReads, '/api/web-submissions/WS-1': { submission: linked }, '/api/actions/by-record': { items: [] } };
  const at = async (user: User) => {
    const page = await open(user, '/leads/website/WS-1', Leads, reads);
    expect(page.text).toContain('Dana Co');
    return links(page.html).filter(h => h.includes('section=customers'));
  };
  expect(await at(custom('leads_website.view'))).toEqual([]);
  expect(await at(custom('leads_website.view', 'settings.manage'))).toEqual(['#/settings?section=customers']);
  expect(await at(manager)).toEqual(['#/settings?section=customers']);
});

const chat = {
  id: 12, fb_thread_id: 'x', account_id: 3, account_no: 1, account_label: 'Denver Buyer', buyer_name: 'Jaden', buyer_location: 'Watertown, MA',
  rating: null, rating_count: null, joined_year: null, listing_id: null, listing_title: 'Server RAM', telegram_topic_id: 5521, telegram_topic_url: null,
  last_message: null, unread: true, failed: true, last_activity_at: day, created_at: day,
};
const said = (id: number, over: object) => ({
  id, seq: id, direction: 'in', source: 'facebook', body: `message ${id}`, images: [], media: [], backfill: false, fb_sent_label: null, send_state: null,
  error: null, typing_ms: null, tg_user_name: null, erp_user_id: null, author_name: null, created_at: day, sent_at: null, ...over,
});
const fbAccount = {
  id: 3, no: 1, fb_uid: '1000', label: 'Denver Buyer', ext_version: '0.3.0', photo_replies: null, restricted: null, restricted_at: null, last_seen_at: day,
  created_at: day, threads: 1, unread: 1, replies_waiting: 0, last_sync_at: null, paused: false, stale_after_sec: 300, config_state: 'up_to_date',
  config_seen_at: null, device: null,
};
const fbReads = {
  '/api/fb-chat/summary': { unread: 1, pending_devices: 0 }, '/api/fb-chat/accounts': { accounts: [fbAccount], next_no: 2, latest_ext_version: '0.3.0' },
  '/api/fb-chat/threads': { threads: [chat] },
  '/api/fb-chat/threads/12/messages': {
    thread: chat, also_messaged: [],
    messages: [said(1, {}), said(2, { direction: 'out', source: 'erp', body: 'Nope', seq: null, send_state: 'failed', error: 'Blocked' })],
  },
};
const fbMore = { '/api/fb-chat/config': { fields: [], entries: [], accounts: [] }, '/api/fb-chat/devices': { devices: [] }, 'POST /api/fb-chat/threads/12/read': { ok: true } };
const Chats = () => <FbChatsPage />;
checks({
  name: 'Facebook chats', key: 'leads_facebook.view', path: '/leads/facebook/chat/12', page: Chats, reads: fbReads, more: fbMore,
  writes: ['Retry', 'textarea', 'Mark as unread', 'Add photos'], says: ['message 1', 'Nope', 'Blocked'],
  unsaid: ['a reply sent from either place'],
});
checks({
  name: 'Facebook accounts', key: 'leads_facebook.view', path: '/leads/facebook/accounts', page: Chats, reads: fbReads, more: fbMore,
  writes: [], says: ['Denver Buyer', 'Click a row for its details'], unsaid: ['Approve a new extension', 'rename, pause'],
});
it('opens a Facebook account for a viewer with nothing to change and no Chrome it was not told of', async () => {
  const row = (readOnly: boolean) => open(manager, '/leads/facebook/accounts', () => (
    <table><tbody><AccountDetail account={fbAccount as never} busy={false} onRename={() => undefined} onPause={() => undefined} onDisconnect={() => undefined} readOnly={readOnly} /></tbody></table>
  ), {});
  const [read, work] = [await row(true), await row(false)];
  expect(read.controls).toEqual([]);
  expect(read.text).not.toContain('None');
  expect(has(work.controls, 'Rename')).toBe(true);
});

const live = { model: 'gpt-x', systemPrompt: 'Judge the post', promptVersionId: 1 };
// A day before the clock settle() draws pages at; the real clock runs past it.
const old = '2026-12-16T12:00:00Z';
const worker = { workerId: 'w-1', role: 'worker', startedAt: old, lastHeartbeatAt: old, secondsSinceHeartbeat: 86_400, loops: {} };
const sub = { name: 'homelabsales', enabled: true, poll_interval_seconds: 90, next_poll_at: null, last_polled_at: null, last_status: null, consecutive_errors: 0, claimed_by: null };
const trackerReads = {
  '/api/tracker/rules': { rules: [] }, '/api/tracker/subreddits': { subreddits: [sub] },
  '/api/tracker/prompt-stats': { versions: [], unmatchedReactions: 0, config: { live, candidate: null, enabledRules: 0 } },
  '/api/tracker/workers': { workers: [worker], total: 1 }, '/api/tracker/matches': { matches: [] },
  '/api/tracker/stats': { posts: {}, oldestPending: null, failed: [] },
};
const trackerMore = {
  '/api/tracker/settings/eval_stall_alert_min': { key: 'k', value: 10 }, '/api/tracker/settings/llm_max_tokens': { key: 'k', value: 900 },
  '/api/tracker/settings/llm_credit_alert_usd': { key: 'k', value: 5 },
};
const Tracker = () => <DesktopTracker />;
checks({
  name: 'Reddit tracker', key: 'tracker.view', path: '/tracker', page: Tracker, reads: trackerReads, more: trackerMore,
  writes: ['Remove w-1'], says: ['w-1'],
});
checks({
  name: 'Reddit tracker workflow', key: 'tracker.view', path: '/tracker/workflow', page: Tracker, reads: trackerReads, more: trackerMore,
  writes: ['Add subreddit', 'Remove subreddit', 'Change the evaluation model', 'checkbox'],
  says: ['r/homelabsales', 'gpt-x', 'Judge the post', 'On'], unsaid: ['Change it through a trial', 'Minimum 30 seconds'],
});
checks({
  name: 'Reddit tracker prompts', key: 'tracker.view', path: '/tracker/prompts', page: Tracker, reads: trackerReads, more: trackerMore,
  writes: ['Start a trial'],
});

const wxTotals = {
  messages: 9, groupsTotal: 2, groupsActive: 1, candidates: 3, posts: 4, buyPosts: 2, sellPosts: 2, buyers: 1, sellers: 1,
  buyQty: null, sellQty: null, buyQtyPosts: null, sellQtyPosts: null,
};
const wxSummary = {
  date: '2026-12-15', windowStart: '2026-12-14T16:00:00Z', windowEnd: '2026-12-15T16:00:00Z', degraded: true, pushedAt: '2026-12-15T16:05:00Z',
  totals: wxTotals, pointCount: 4, storedPoints: 4, partial: false, readThrough: '2026-12-15T16:00:00Z',
};
const wxDay = {
  ...wxSummary, summary: '- Prices up', warnings: ['Group A went quiet'], groups: [], prevDate: null, nextDate: null, rerun: null,
  traders: null, sentiment: null, warningAcks: [],
};
const wxReads = {
  '/api/wechat-market/days': { days: [wxSummary], today: '2026-12-17' }, '/api/wechat-market/days/2026-12-15?': { day: wxDay, rows: [] },
  '/api/wechat-market/days/2026-12-15/rerun': { rerun: null },
  '/api/wechat-market/settings': { summaryPrompt: { value: null, default: 'Write the notes', updatedBy: null, updatedAt: null } },
};
const Wechat = () => <DesktopWechat />;
checks({
  name: 'WeChat', key: 'wechat.view', path: '/wechat/2026-12-15', page: Wechat, reads: wxReads,
  writes: ['Run now', 'Re-run', 'Acknowledge'], says: ['Group A went quiet'],
});
const wxWord = {
  key: 'DDR4|Samsung|32|CB2|2666|2Rx4|server', detail: 'full', ddr: 'DDR4', brand: 'Samsung', capacityGb: 32, code: 'CB2',
  speed: 2666, rank: '2Rx4', form: 'server', traders: 3, buyers: 2, sellers: 1, bid: null, ask: null, daily: [2, 3], trend: 'flat',
};
checks({
  name: 'WeChat popular RAM', key: 'wechat.view', path: '/wechat/2026-12-15?view=popular&ddr=ddr4', page: Wechat,
  reads: {
    ...wxReads,
    '/api/wechat-market/days/2026-12-15/popular?ddr=DDR4': {
      from: '2026-11-16', date: '2026-12-15', ddr: 'DDR4', ready: true, words: [wxWord], unplaced: 0, coverage: { groups: 1, priced: 0 },
    },
  },
  writes: ['Run now', 'Re-run'], says: ['CB2 32G', '2666 · 2Rx4'],
});
checks({
  name: 'WeChat settings', key: 'wechat.view', path: '/wechat/2026-12-15?view=settings', page: Wechat, reads: wxReads,
  writes: ['textarea', 'Save'], says: ['Write the notes'],
});
