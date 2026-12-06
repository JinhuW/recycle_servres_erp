// Read tools that answer through the SPA's own GET handlers (../bridge.ts).
// Adding one is a registry entry: its scope, its schema and which routes it
// reads. Only GET paths named here are reachable; there is no generic
// "call any route" tool, by design.

import type { OAuthScope, User, Env } from '../../types';
import { bridgeGet, bridgeList, segment } from '../bridge';

type Args = Record<string, unknown>;
type Reader = {
  get: (path: string, query?: Record<string, string | undefined>) => Promise<any>;
  list: (path: string, listKey: string, query?: Record<string, string | undefined>) => Promise<any>;
};

export type BridgedTool = {
  scope: OAuthScope;
  def: {
    name: string;
    description: string;
    inputSchema: { type: 'object'; properties: Record<string, any>; required?: string[]; additionalProperties: false };
    annotations: { title: string; readOnlyHint: true; openWorldHint: false };
  };
  run: (r: Reader, args: Args) => Promise<unknown>;
};

export function readerFor(env: Env, user: User): Reader {
  return {
    get: (path, query) => bridgeGet(env, user, path, query),
    list: (path, listKey, query) => bridgeList(env, user, path, listKey, query),
  };
}

const str = (a: Args, k: string): string | undefined => {
  const v = a[k];
  if (v === undefined || v === null) return undefined;
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  throw new Error(`${k} must be a string`);
};
const flag = (a: Args, k: string, on: string): string | undefined => (a[k] === true ? on : undefined);

const S = (description: string, extra: Record<string, unknown> = {}) => ({ type: 'string', description, ...extra });
const B = (description: string) => ({ type: 'boolean', description });
const DATE = (what: string) => S(`${what}, YYYY-MM-DD`);

const PAGING_NOTE =
  'Returns the COMPLETE list: the tool follows every page itself, and `count` is the number of rows returned. ' +
  'Only if `complete` is false did it stop at its size cap; then call again passing `cursor` for the rest. ' +
  'When the user asks for all rows, show all of them.';

const tool = (
  scope: OAuthScope, name: string, title: string, description: string,
  properties: Record<string, any>, run: BridgedTool['run'], required?: string[],
): BridgedTool => ({
  scope,
  def: {
    name,
    description: `Read-only. ${description} Requires the ${scope} scope.`,
    inputSchema: { type: 'object', properties, ...(required ? { required } : {}), additionalProperties: false },
    annotations: { title, readOnlyHint: true, openWorldHint: false },
  },
  run,
});

const RECORD_KINDS = { po: 'purchase order (e.g. "PO-1234")', sell_order: 'sell order (e.g. "SO-1234")' };

export const BRIDGED_TOOLS: BridgedTool[] = [
  // ── finance:read ──────────────────────────────────────────────────────────
  tool('finance:read', 'get_dashboard', 'Business dashboard',
    'The manager dashboard, exactly as the ERP shows it, for a reporting window. kpis: count, cost (purchase spend ' +
    'on POs past Draft), revenue, profit and commission from REALIZED sales (sell-order lines of Done sell orders, ' +
    'dated by when the order became Done), with `prev` for the equal-length window before; unknownCost counts ' +
    'sold lines with no known cost. series: revenue / cost / profit per bucket. leaderboard: purchasers by cost or ' +
    'commission. byCat: the split by category (RAM / SSD / HDD / Other). recent: the latest purchasing activity. ' +
    'All money is USD. Use this, not your own sums, for profit, cost or commission. Window: pass range, or from ' +
    'and to (at most 1,100 days); default the last 30 days. Days are Denver business days.',
    {
      range: S('preset window', { enum: ['7d', '30d', '90d', 'mtd', 'ytd', '12m', 'all'] }),
      from: DATE('window start (with to)'),
      to: DATE('window end, inclusive (with from)'),
      bucket: S('series bucket; chosen from the window when omitted', { enum: ['day', 'week', 'month'] }),
      leaderboardBy: S('leaderboard ranking', { enum: ['cost', 'commission'] }),
    },
    (r, a) => r.get('/api/dashboard', {
      range: str(a, 'range'), from: str(a, 'from'), to: str(a, 'to'), bucket: str(a, 'bucket'), lb: str(a, 'leaderboardBy'),
    })),

  tool('finance:read', 'get_accounting_summary', 'Accounting summary',
    'The internal CNY ledger (Accounting page) for a window: opening balance, received, paid and closing balance ' +
    '(amounts in CNY), the split by kind (purchase, commission, sale, after_sales, other), each manager\'s running ' +
    'balance (the cash they hold for the company), the review backlog and the FX rate used. from and to are ' +
    'required; managerId narrows to one manager\'s entries.',
    { from: DATE('window start'), to: DATE('window end, inclusive'), managerId: S('a manager\'s user id') },
    (r, a) => r.get('/api/accounting/summary', { from: str(a, 'from'), to: str(a, 'to'), managerId: str(a, 'managerId') }),
    ['from', 'to']),

  tool('finance:read', 'list_accounting_entries', 'List accounting entries',
    `Ledger entries (CNY) newest first, each with date, direction (in / out), kind, method, amount, counterparty, ` +
    `the manager who paid or received, the linked record (PO, sell order, after-sales case) and review state. ` +
    `${PAGING_NOTE}`,
    {
      from: DATE('on or after'), to: DATE('on or before'),
      direction: S('money in or out', { enum: ['in', 'out'] }),
      kind: S('entry kind', { enum: ['purchase', 'commission', 'sale', 'after_sales', 'other'] }),
      method: S('payment method', { enum: ['bank', 'alipay', 'wechat', 'cash', 'other'] }),
      review: S('review state', { enum: ['open', 'changed', 'queried', 'reviewed'] }),
      managerId: S('a manager\'s user id'),
      q: S('free-text search'),
      cursor: S('resume a partial result'),
    },
    (r, a) => r.list('/api/accounting/entries', 'rows', {
      from: str(a, 'from'), to: str(a, 'to'), direction: str(a, 'direction'), kind: str(a, 'kind'),
      method: str(a, 'method'), review: str(a, 'review'), managerId: str(a, 'managerId'), q: str(a, 'q'),
      cursor: str(a, 'cursor'),
    })),

  tool('finance:read', 'get_accounting_entry', 'Get accounting entry',
    'One ledger entry in full, with its attachments and review history. Get ids from list_accounting_entries.',
    { id: S('entry id') },
    (r, a) => r.get(`/api/accounting/entries/${segment(a.id, 'id')}`), ['id']),

  tool('finance:read', 'get_accounting_for_record', 'Accounting for a record',
    'Every ledger entry tied to one purchase order, sell order or after-sales case: what was paid or received ' +
    'for it, and by whom. For a PO it returns two sides, purchase (paid to the supplier) and commission (paid to ' +
    'the purchaser); a side with no entries is null.',
    {
      kind: S('the record type', { enum: ['po', 'sell_order', 'after_sales'] }),
      id: S('the record id, e.g. PO-1234, SO-1234 or an after-sales id'),
    },
    async (r, a) => {
      const id = segment(a.id, 'id');
      // A PO's ledger has two sides, the supplier and the purchaser's commission.
      if (a.kind === 'po') {
        const settled = (kind: string) => r.get(`/api/accounting/by-order/${id}`, { kind })
          .catch((e: Error) => { if (/HTTP 404/.test(e.message)) return null; throw e; });
        return { purchase: await settled('purchase'), commission: await settled('commission') };
      }
      const base = { sell_order: 'by-sell-order', after_sales: 'by-after-sales' }[String(a.kind)];
      if (!base) throw new Error('kind must be po, sell_order or after_sales');
      return r.get(`/api/accounting/${base}/${id}`);
    }, ['kind', 'id']),

  tool('finance:read', 'list_bank_transactions', 'List bank transactions',
    `Bank and PayPal transactions (USD unless a row says otherwise), with their reconciliation: the PO or sell ` +
    `order each is linked to, pairing, ignore and dispute state, assignee and notes. Amount is negative for money ` +
    `out. ${PAGING_NOTE}`,
    {
      status: S('reconciliation state', { enum: ['all', 'unlinked', 'linked', 'ignored', 'transfer'] }),
      source: S('where it came from', { enum: ['all', 'mercury', 'paypal'] }),
      direction: S('money in or out', { enum: ['all', 'in', 'out'] }),
      settle: S('settlement state', { enum: ['all', 'settled', 'pending', 'failed', 'reversed'] }),
      orderId: S('only rows linked to this PO'),
      sellOrderId: S('only rows linked to this sell order'),
      assignee: S('only rows assigned to this user id'),
      hasMatch: B('only unlinked rows the matcher has a suggestion for'),
      dispute: B('only disputed rows'),
      q: S('free-text search on description, counterparty, amount'),
      cursor: S('resume a partial result'),
    },
    (r, a) => r.list('/api/bank-transactions', 'rows', {
      status: str(a, 'status'), source: str(a, 'source'), direction: str(a, 'direction'), settle: str(a, 'settle'),
      orderId: str(a, 'orderId'), sellOrderId: str(a, 'sellOrderId'), assignee: str(a, 'assignee'),
      hasMatch: flag(a, 'hasMatch', '1'), dispute: flag(a, 'dispute', '1'), q: str(a, 'q'), cursor: str(a, 'cursor'),
    })),

  tool('finance:read', 'get_bank_transaction_stats', 'Bank reconciliation stats',
    'Counts and totals of unlinked (unreconciled) bank transactions, the reconciliation backlog.',
    { direction: S('money in or out', { enum: ['in', 'out'] }) },
    (r, a) => r.get('/api/bank-transactions/stats', { direction: str(a, 'direction') })),

  tool('finance:read', 'get_payments_for_record', 'Payments for a record',
    'The bank transactions linked to one purchase order (supplierPayments and commissionPayments) or sell ' +
    'order (what the customer paid us).',
    { kind: S('the record type', { enum: Object.keys(RECORD_KINDS) }), id: S('PO-… or SO-… id') },
    async (r, a) => {
      const id = segment(a.id, 'id');
      if (a.kind === 'po') {
        return {
          supplierPayments: await r.get(`/api/bank-transactions/by-order/${id}`),
          commissionPayments: await r.get(`/api/bank-transactions/by-order/${id}`, { kind: 'commission' }),
        };
      }
      if (a.kind === 'sell_order') return r.get(`/api/bank-transactions/by-sell-order/${id}`);
      throw new Error('kind must be po or sell_order');
    }, ['kind', 'id']),

  tool('finance:read', 'list_internal_transactions', 'List internal transactions',
    `Internal transfers between the company's own accounts, each with the bank rows it groups. ${PAGING_NOTE}`,
    { q: S('free-text search'), cursor: S('resume a partial result') },
    (r, a) => r.list('/api/internal-transactions', 'rows', { q: str(a, 'q'), cursor: str(a, 'cursor') })),

  tool('finance:read', 'get_fx_rates', 'FX rates',
    'The exchange rates the ERP converts with (to USD), latest first, with when each was fetched.',
    {}, (r) => r.get('/api/workspace/fx-rates')),

  // ── po:read ───────────────────────────────────────────────────────────────
  tool('po:read', 'list_purchase_orders', 'List purchase orders',
    `Purchase orders (what we bought from suppliers), newest first. Each has id, status (Draft, In Transit, ` +
    `Reviewing, Ready to Pay, Done), purchaser, supplier, category, warehouse, qty, lineCount, totalCost (USD), ` +
    `revenue and profit as priced, and realized (what its units earned on Done sell orders, net of commission). ` +
    `${PAGING_NOTE}`,
    {
      status: S('order status', { enum: ['Draft', 'In Transit', 'Reviewing', 'Ready to Pay', 'Done', 'Sold'] }),
      category: S('category', { enum: ['RAM', 'SSD', 'HDD', 'Other'] }),
      includeArchived: B('include archived orders'),
      cursor: S('resume a partial result'),
    },
    (r, a) => r.list('/api/orders', 'orders', {
      status: str(a, 'status'), category: str(a, 'category'),
      includeArchived: flag(a, 'includeArchived', 'true'), cursor: str(a, 'cursor'),
    })),

  tool('po:read', 'get_purchase_order', 'Get purchase order',
    'One purchase order in full: header, supplier, payment and commission details, status notes, and every line ' +
    '(product #, part number, spec, condition, qty, unit cost, sell price, status, warehouse, what sold).',
    { id: S('PO id, e.g. "PO-1234"') },
    (r, a) => r.get(`/api/orders/${segment(a.id, 'id')}`), ['id']),

  tool('po:read', 'get_purchase_order_history', 'Purchase order history',
    'The audit trail of one purchase order: every status change, edit and note, with who and when.',
    { id: S('PO id') },
    (r, a) => r.get(`/api/orders/${segment(a.id, 'id')}/events`), ['id']),

  tool('po:read', 'get_purchase_order_checks', 'Purchase order review checks',
    'Review mode for one purchase order: the per-line checks done on receipt (counted, tested, condition), the ' +
    'extras found, and the price each line has fetched on sell orders.',
    { id: S('PO id') },
    async (r, a) => {
      const id = segment(a.id, 'id');
      const [checks, sellOrderPrices] = [await r.get(`/api/orders/${id}/checks`), await r.get(`/api/orders/${id}/sell-order-prices`)];
      return { checks, sellOrderPrices };
    }, ['id']),

  tool('po:read', 'list_inbound_packages', 'Inbound packages',
    'Packages on their way in from suppliers, with carrier, tracking status and the PO each belongs to, plus ' +
    'counts by status.',
    {},
    async (r) => ({ packages: await r.get('/api/packages'), counts: await r.get('/api/packages/inbound-counts') })),

  // ── inventory:read ────────────────────────────────────────────────────────
  tool('inventory:read', 'search_inventory', 'Search inventory',
    `Inventory lots (one row per PO line), as on the Inventory page: part number, spec, condition, qty, ` +
    `committed qty, warehouse, status, unit cost, sell price, profit, margin, age and the PO it came on. Sold and ` +
    `archived lots are left out unless includeSold or an explicit status asks for them. ${PAGING_NOTE}`,
    {
      q: S('search part number, brand, description'),
      category: S('category', { enum: ['RAM', 'SSD', 'HDD', 'Other'] }),
      status: S('line status, e.g. "Reviewing", "Done", "Sold"'),
      warehouse: S('warehouse id, e.g. "WH-LA1"'),
      includeSold: B('include sold lots'),
      cursor: S('resume a partial result'),
    },
    (r, a) => r.list('/api/inventory', 'items', {
      q: str(a, 'q'), category: str(a, 'category'), status: str(a, 'status'), warehouse: str(a, 'warehouse'),
      includeSold: flag(a, 'includeSold', '1'), cursor: str(a, 'cursor'),
    })),

  tool('inventory:read', 'get_inventory_item', 'Get inventory lot',
    'One inventory lot in full, with the sell orders that hold or sold its units and its eBay listings.',
    { id: S('inventory id (a lot id from search_inventory)') },
    async (r, a) => {
      const id = segment(a.id, 'id');
      const { item } = await r.get(`/api/inventory/${id}`);
      const sellOrders = await r.get(`/api/inventory/${id}/sell-orders`);
      const ebayListings = await r.get(`/api/inventory/${id}/ebay-listings`);
      return { item, sellOrders: sellOrders.items, ebayListings: ebayListings.items };
    }, ['id']),

  tool('inventory:read', 'list_inventory_products', 'Inventory by product',
    'Inventory grouped by product (part number + spec), with total qty, lots, warehouses, cost and sell price: the ' +
    'Products view. Good for "how many of X do we have".',
    {
      q: S('search part number, brand, description'),
      category: S('category', { enum: ['RAM', 'SSD', 'HDD', 'Other'] }),
      status: S('line status filter'),
      warehouse: S('warehouse id'),
      includeSold: B('include sold units'),
      sort: S('sort column, as the page offers'),
      dir: S('sort direction', { enum: ['asc', 'desc'] }),
    },
    (r, a) => r.get('/api/inventory/products', {
      q: str(a, 'q'), category: str(a, 'category'), status: str(a, 'status'), warehouse: str(a, 'warehouse'),
      includeSold: flag(a, 'includeSold', '1'), sort: str(a, 'sort'), dir: str(a, 'dir'),
    })),

  tool('inventory:read', 'get_part_history', 'Part history',
    'Every inventory event for one part number: received, transferred, put on a sell order, sold, adjusted. Use it ' +
    'for "when did we last buy or sell X and at what price".',
    { partNumber: S('the part number') },
    (r, a) => r.get('/api/inventory/events/by-part', { partNumber: str(a, 'partNumber') }), ['partNumber']),

  tool('inventory:read', 'list_inventory_events', 'Inventory events',
    'The inventory event feed across all parts, newest first.',
    { kind: S('event kind'), q: S('free-text search') },
    (r, a) => r.get('/api/inventory/events/all', { kind: str(a, 'kind'), q: str(a, 'q') })),

  tool('inventory:read', 'list_transfer_orders', 'Transfer orders',
    `Stock transfers between warehouses, with lines and status. ${PAGING_NOTE}`,
    { status: S('transfer status'), cursor: S('resume a partial result') },
    (r, a) => r.list('/api/inventory/transfer-orders', 'orders', { status: str(a, 'status'), cursor: str(a, 'cursor') })),

  tool('inventory:read', 'get_reference_data', 'Reference data',
    'The lists other tools\' ids refer to: warehouses, categories, item types, catalog options (brands, ' +
    'conditions, specs) and staff names.',
    {},
    async (r) => ({
      lookups: await r.get('/api/lookups'),
      warehouses: await r.get('/api/warehouses'),
      members: await r.get('/api/members/names'),
    })),
];
