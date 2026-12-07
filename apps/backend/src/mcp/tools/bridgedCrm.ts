// Customers, suppliers, after-sales cases and website submissions, read through the SPA's own GET routes (crm:read).
// See bridgeKit.ts for the helpers and docs/superpowers/plans/2026-12-05-mcp-full-coverage.md
// for which routes belong here.

import { MAX_RESULT_CHARS, segment } from '../bridge';
import { UUID_RE } from '../../lib/pagination';
import { type BridgedTool, type Granted, PAGING_NOTE, S, str, tool } from './bridgeKit';

// GET /api/customers has no cursor: it answers at most this many rows.
const CUSTOMER_CAP = 500;
// GET /api/suppliers pages by offset. A supplier row is ~700 chars, so pages
// the size of the other lists' keep the size cap from overshooting by much.
const SUPPLIER_PAGE = 200;

const AFTER_SALES_STATUSES = ['Open', 'In progress', 'Awaiting return', 'Resolved', 'Cancelled'];

// A supplier's spend is the sum of its PO totals, which po:read guards.
const SPEND_SCOPE = 'po:read' as const;
const SPEND_NOTE = `spendTotal and spendRecent need ${SPEND_SCOPE}; without it they are left out`;

type Row = Record<string, unknown>;

/** A supplier with its money left out unless the token may read POs. */
function supplierFor(s: Row, granted: Granted): Row {
  if (granted.has(SPEND_SCOPE)) return s;
  const { spendTotal: _t, spendRecent: _r, ...rest } = s;
  return {
    ...rest,
    ...(Array.isArray(s.orders) ? { orders: s.orders.map(({ total_cost: _c, ...o }: Row) => o) } : {}),
    ...(Array.isArray(s.sold) ? { sold: s.sold.map(({ spend: _s, ...o }: Row) => o) } : {}),
  };
}

/** A uuid id, checked here: the route casts it, so a malformed one would 500 rather than 404. */
function uuid(value: unknown, name: string): string {
  const id = segment(value, name);
  if (!UUID_RE.test(id)) throw new Error(`${name} must be a uuid`);
  return id;
}

export const CRM_TOOLS: BridgedTool[] = [
  // ── customers (who we sell to) ────────────────────────────────────────────
  tool('crm:read', 'list_customers', 'List customers',
    'Customers (the buyers we sell to), sorted by name. Each row (snake_case, as the route sends it) has id, name, ' +
    'short_name, contact_name, contact_email, contact_phone, address, country, region, tags, notes, active, ' +
    'created_at, and from their sell orders: lifetime_revenue (USD, lines of Done sell orders, archived ones ' +
    'included), outstanding (USD, lines of orders that are committed but not yet Done: shipped or awaiting ' +
    'payment; Drafts and Closed orders count in neither), order_count (every sell order, any status) and ' +
    'last_order. The route answers at most 500 rows and has no paging: `complete` is false if that cap was hit, ' +
    'then narrow with q or status.',
    {
      q: S('search name or short name'),
      status: S('active flag; default all', { enum: ['active', 'inactive', 'all'] }),
    },
    async (r, a) => {
      const { items } = await r.get('/api/customers', {
        q: str(a, 'q'), status: str(a, 'status'), limit: String(CUSTOMER_CAP),
      });
      return { count: items.length, complete: items.length < CUSTOMER_CAP, items };
    }),

  // ── suppliers ("Clients" in the UI: who we buy from) ──────────────────────
  tool('crm:read', 'list_suppliers', 'List suppliers',
    'Suppliers: the people we buy from (called "Clients" in the UI). Sorted by next follow-up date, then name. ' +
    'Each has id, name, company, phone, email, address, ownerId / ownerName (the purchaser whose book it is), ' +
    'source, status (prospect, active, archived), supplies, preferences (payment, logistics, contact, bestTime, ' +
    'price), notes, and derived fields: tier (A / B / C by recency-weighted 12-month spend across the company), ' +
    'health (new, ok, quiet, lost), cadenceDays, typicalGapDays, poCount, spendTotal and spendRecent (USD PO ' +
    'totals, all time and last 365 days, archived POs left out), lastPoAt, daysSinceLastPo, itemTypes, rhythm ' +
    '(days-ago of each PO, newest 60), nextFollowUpAt, lastContactedAt, daysUntilDue and dueState (overdue, ' +
    'today, soon, later, none). `counts` (due, soon, quiet, total) counts the non-archived suppliers that match ' +
    'q and status, before the health and follow filters; with status archived they are all 0. ' +
    `${SPEND_NOTE}. Returns the COMPLETE list: the tool reads every page itself and \`count\` is the ` +
    'rows returned. Only if `complete` is false did it stop at its size cap; then call again with `offset` set ' +
    'to `nextOffset`.',
    {
      q: S('search name, company, city, phone, email, supplies'),
      status: S('standing; default live (prospect + active)', { enum: ['live', 'prospect', 'archived', 'all'] }),
      health: S('quiet = only quiet or lost suppliers', { enum: ['quiet', 'all'] }),
      follow: S('follow-up filter: due = overdue or today, soon = within 7 days', { enum: ['due', 'soon', 'all'] }),
      offset: S('resume a partial result at this row offset'),
    },
    async (r, a, granted) => {
      const query = { q: str(a, 'q'), status: str(a, 'status'), health: str(a, 'health'), follow: str(a, 'follow') };
      const offset = str(a, 'offset');
      if (offset !== undefined && !/^\d+$/.test(offset)) throw new Error('offset must be a whole number');
      const items: unknown[] = [];
      let next: number | null = offset === undefined ? 0 : Number(offset);
      let size = 0;
      let last: Record<string, unknown> = {};
      while (next !== null && size < MAX_RESULT_CHARS) {
        const page = await r.get('/api/suppliers', { ...query, limit: String(SUPPLIER_PAGE), offset: String(next) });
        items.push(...(page.items as Row[]).map(i => supplierFor(i, granted)));
        size += JSON.stringify(page.items).length;
        last = page;
        next = typeof page.nextOffset === 'number' && page.items.length > 0 ? page.nextOffset : null;
      }
      return {
        counts: last.counts,
        count: items.length,
        complete: next === null,
        ...(next === null ? {} : {
          nextOffset: next,
          note: 'Partial: the result hit its size cap. Call again with offset = nextOffset for the rest.',
        }),
        items,
      };
    }),

  tool('crm:read', 'get_supplier', 'Get supplier',
    'One supplier in full: every field list_suppliers gives, plus canEdit, timeline (the contact log: kind, body, ' +
    'author, created_at; newest 100), orders (their purchase orders: id, lifecycle, total_cost in USD, ' +
    'created_at; newest 50, archived left out) and sold (what they have sold us by item type: qty as bought and ' +
    'spend in USD; top 12). Get ids from list_suppliers. Without po:read the money (spendTotal, spendRecent, ' +
    'each order\'s total_cost, sold spend) is left out.',
    { id: S('supplier id (a uuid)') },
    async (r, a, granted) => supplierFor(await r.get(`/api/suppliers/${uuid(a.id, 'id')}`), granted), ['id']),

  // ── after-sales (customer comes back about goods on a sold order) ─────────
  tool('crm:read', 'list_after_sales', 'List after-sales cases',
    `After-sales cases, newest first: a customer came back about goods on a sold order, settled by a return or ` +
    `a discount. Each has id, status (${AFTER_SALES_STATUSES.join(', ')}), resolution (return, discount or ` +
    `null), issue, amount with currency (the refund or price cut in that currency, USD or CNY; null if not ` +
    `agreed yet), createdAt, updatedAt, closedAt, sellOrder (id, status, currency), customer (id, name, short), ` +
    `assignee, lineCount and qty. A case is a record only: it moves no stock and changes no revenue. ` +
    `${PAGING_NOTE}`,
    {
      status: S('case status', { enum: AFTER_SALES_STATUSES }),
      q: S('search case id, sell order id, customer name, issue'),
      cursor: S('resume a partial result'),
    },
    (r, a) => r.list('/api/after-sales', 'rows', {
      status: str(a, 'status'), q: str(a, 'q'), cursor: str(a, 'cursor'),
    })),

  tool('crm:read', 'get_after_sales_summary', 'After-sales summary',
    'After-sales totals across every case: byStatus maps each status to its count and amount. Amounts are USD; ' +
    'a CNY case is converted at the ledger rate of the day it opened.',
    {},
    (r) => r.get('/api/after-sales/summary')),

  tool('crm:read', 'get_after_sales', 'Get after-sales case',
    'One after-sales case in full, under `case`: status, resolution, issue, amount and currency (USD or CNY), ' +
    'dates, assignee, createdBy, sellOrder, customer, lines (the goods in question: label, partNumber, qty, ' +
    'unitPrice in USD as sold), events (the case history: created, status changes with from / to, edits and ' +
    'notes, each with actor and time) and allowedTo (statuses it may move to next). Get ids from ' +
    'list_after_sales.',
    { id: S('case id') },
    (r, a) => r.get(`/api/after-sales/${segment(a.id, 'id')}`), ['id']),

  tool('crm:read', 'get_after_sales_for_sell_order', 'After-sales for a sell order',
    'The after-sales cases opened on one sell order, newest first, under `cases`: id, status, resolution, amount, ' +
    'currency (USD or CNY), issue, createdAt, closedAt. Empty when there are none (or the order does not exist).',
    { sellOrderId: S('sell order id, e.g. "SO-1234"') },
    (r, a) => r.get(`/api/after-sales/by-order/${segment(a.sellOrderId, 'sellOrderId')}`), ['sellOrderId']),

  // ── web submissions (the public sites' forms) ─────────────────────────────
  tool('crm:read', 'list_web_submissions', 'List web submissions',
    `Enquiries from the public websites' forms, newest first: ram4cash.com sell lots, recycleservers.com quote ` +
    `requests and catalog offers. Each has id, site (ram4cash, recycleservers), kind (sell_lot, quote, ` +
    `catalog_offer), status (new, contacted, converted, archived, spam), name, company, email, phone, notes, ` +
    `source, payload (the form's own fields, e.g. the lines offered), orderId (the Draft PO a sell lot was ` +
    `converted to), staffNote, honeypot (non-empty means a bot filled the trap field), handledBy, customer, ` +
    `photoCount, createdAt, updatedAt. \`counts\` gives the number per status under the site and q filters. ` +
    `${PAGING_NOTE}`,
    {
      site: S('which website', { enum: ['ram4cash', 'recycleservers'] }),
      status: S('triage status', { enum: ['new', 'contacted', 'converted', 'archived', 'spam'] }),
      q: S('search id, email, name, company'),
      cursor: S('resume a partial result'),
    },
    (r, a) => r.list('/api/web-submissions', 'items', {
      site: str(a, 'site'), status: str(a, 'status'), q: str(a, 'q'), cursor: str(a, 'cursor'),
    })),

  tool('crm:read', 'get_web_submission', 'Get web submission',
    'One website submission in full: `submission` (every field list_web_submissions gives, plus photos: id, ' +
    'lineIndex, filename, mimeType and url, a link to the image, not its bytes) and `messages`, the email thread ' +
    'with the sender, oldest first (direction in / out, from, to, subject, body as plain text, status, error, ' +
    'dmarc, attachmentNames, author, createdAt). Get ids from list_web_submissions.',
    { id: S('submission id') },
    async (r, a) => {
      const id = segment(a.id, 'id');
      const { submission } = await r.get(`/api/web-submissions/${id}`);
      // The route also returns the shared mailbox's config (`mail`); an agent reading the thread needs none of it.
      const { messages } = await r.get(`/api/web-submissions/${id}/messages`);
      return { submission, messages };
    }, ['id']),
];
