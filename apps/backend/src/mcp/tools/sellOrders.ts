import type postgres from 'postgres';
import { inventoryLabel, inventorySpec, type InventoryAttrs } from '../../lib/inventoryLabel';
import { getWorkspaceSetting } from '../../lib/settings';
import { isSupportedCurrency, type SupportedCurrency } from '../../lib/fx';
import { createSellOrderDraft, type DraftLineInput } from '../../services/sellOrderCreate';
import { searchSellableInventory } from '../../services/sellableInventory';
import { KNOWN_STATUSES } from '../../services/sellOrderStatus';
import { allLimited } from '../../lib/concurrency';
import { escapeLike } from '../../lib/pagination';
import { dayStart } from '../../lib/reporting-window';
import { REPORTING_TZ, isIsoDate, type IsoDate } from '@recycle-erp/shared';
import { poLineNo, sellLineOrder } from '../../lib/poLineNo';

export const SELL_ORDER_TOOL_DEFS = [
  {
    name: 'search_sellable_inventory',
    description:
      'Read-only. List inventory lots (a PO\'s products, one row per lot) that can currently be put on a sell order — status Reviewing or Done, on ' +
      'an unarchived PO, with units left after every Shipped or Awaiting payment sell order takes the quantity it ' +
      'names — newest first. Use this to find the inventoryId ' +
      'values that create_sell_order_draft requires. Each row includes: inventoryId (pass this to ' +
      'create_sell_order_draft), ' +
      'category, label and subLabel (the display name the draft will store), partNumber, condition, warehouseId ' +
      'and warehouseName, availableQty (the units still free: the line\'s quantity minus what committed sell ' +
      'orders hold), draftCount (how many other ' +
      'Draft or Packing orders already propose this line — they are proposals, so a line may appear on several ' +
      'and only the first one promoted keeps it), and sellPrice (the price already ' +
      'assigned to the line, in USD — advisory; you still choose each line\'s unitPrice), sourceOrderId (the PO ' +
      'the line came in on), sourceLineNo (the product\'s # on that PO — stable: it never changes, and a lot split off by a transfer shares it), and the structured spec behind subLabel: type (Desktop / Server / Laptop), ' +
      'classification, rank, speed, interface, formFactor, health. Filter with query ' +
      '(matches brand / part number / description / category) and warehouseId. Returns every match unless you ' +
      'pass limit, so the array is the complete list: when the user asks for all of it, show every row rather ' +
      'than a sample. Requires the sellorder:read scope.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'case-insensitive match against brand, part number, description, category' },
        warehouseId: { type: 'string', description: 'optional warehouse id filter (e.g. "WH-LA1")' },
        limit: { type: 'integer', minimum: 1, description: 'optional cap on rows; omit it for every match' },
      },
      additionalProperties: false,
    },
    annotations: { title: 'Search sellable inventory', readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'list_sell_orders',
    description:
      'Read-only. List sell orders, newest first. Returns { count, orders } where orders is the COMPLETE list ' +
      'matching the filters: there is no paging and nothing is left out, so count is the true total. When the ' +
      'user asks for the orders, show all of them (a table works well) rather than a sample. Each order has: ' +
      'id (e.g. SO-1234; pass it to get_sell_order), status (Draft, Packing, Shipped, Awaiting payment, Done or ' +
      'Closed), createdAt, updatedAt, doneAt, archived, customer { id, name, short, region }, currency (the ' +
      'currency it was sold in), productCount (products, by #), qty (units), totalUsd, nativeTotal (in ' +
      'currency), notes. Filters: status, customer (matches name or short name), from / to (YYYY-MM-DD, on the ' +
      'creation date, inclusive), includeArchived (default false). Requires the sellorder:read scope.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', description: 'only orders in this status, e.g. "Draft", "Shipped", "Done"' },
        customer: { type: 'string', description: 'case-insensitive match against the customer name or short name' },
        from: { type: 'string', description: 'created on or after this Denver business day, YYYY-MM-DD' },
        to: { type: 'string', description: 'created on or before this Denver business day, YYYY-MM-DD' },
        includeArchived: { type: 'boolean', default: false, description: 'include archived orders' },
      },
      additionalProperties: false,
    },
    annotations: { title: 'List sell orders', readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'get_sell_order',
    description:
      'Read-only. One sell order in full: id, status, dates, customer, currency, fxRateToUsd, notes, totals ' +
      '(totalUsd, nativeTotal), statusNotes (the note left at each status, such as tracking or payment ' +
      'details) and every line, none left out. Each line has no (the product\'s # on the order; null where ' +
      'the line has not been numbered yet), category, ' +
      'label, sub (spec), partNumber, condition, qty, unitPriceUsd, nativeUnitPrice, lineTotalUsd, warehouse, ' +
      'inventoryId, sourceOrderId (the PO it came in on) and sourceLineNo. Get ids from list_sell_orders. ' +
      'Requires the sellorder:read scope.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'sell order id, e.g. "SO-1234"' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    annotations: { title: 'Get sell order', readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'create_sell_order_draft',
    description:
      'Write. Create a Draft sell order from inventory lines. Each line references a sellable line by ' +
      'inventoryId (get them from search_sellable_inventory) plus a qty (>0) and unitPrice (>=0, in the order ' +
      'currency). Descriptive fields (category, label, part number, warehouse, condition) are taken from the ' +
      'referenced inventory line — do not supply them. customerId defaults to the MCP customer when omitted. ' +
      'currency is USD (default) or CNY; unitPrice is the native price and is converted to USD on store. On ' +
      'success returns { id, status, customerId, lineCount (the lines created), productCount (the products ' +
      'they make, by # — lots of one product share one), currency }. Errors (an unknown inventoryId, a ' +
      'line that is no longer sellable or whose PO is archived, a qty above what committed sell orders leave ' +
      'free, an unknown customerId) come back as a normal tool result with isError set and a message saying ' +
      'what failed — fix the arguments and ' +
      'retry rather than treating the tool as unavailable. Requires the sellorder:write scope (a ' +
      'sellorder:read-only token is rejected).',
    inputSchema: {
      type: 'object',
      properties: {
        customerId: { type: 'string', description: 'customer UUID; defaults to the MCP customer if omitted' },
        currency: { type: 'string', enum: ['USD', 'CNY'], default: 'USD', description: 'order currency (default USD)' },
        notes: { type: 'string', maxLength: 2000, description: 'optional order-level note' },
        lines: {
          type: 'array',
          minItems: 1,
          description: 'at least one line; each references a sellable inventory line',
          items: {
            type: 'object',
            properties: {
              inventoryId: { type: 'string', description: 'id from search_sellable_inventory' },
              qty: { type: 'integer', minimum: 1, description: 'quantity to sell (>0, <= availableQty)' },
              unitPrice: { type: 'number', minimum: 0, description: 'price per unit in the order currency (>=0)' },
            },
            required: ['inventoryId', 'qty', 'unitPrice'],
            additionalProperties: false,
          },
        },
      },
      required: ['lines'],
      additionalProperties: false,
    },
    // Creates a Draft and nothing else — no existing record is overwritten or
    // removed — but calling it twice makes two drafts, so not idempotent.
    annotations: {
      title: 'Create sell order draft',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
] as const;

export async function callSearchSellableInventory(
  sql: postgres.Sql,
  args: { query?: string; warehouseId?: string; limit?: number },
) {
  const rows = await searchSellableInventory(sql, { query: args.query, warehouseId: args.warehouseId, limit: null });
  // Cut here rather than in SQL: the shared search stops at the REST picker's
  // 201, and a caller asking for 500 means 500.
  return Number.isInteger(args.limit) && (args.limit as number) > 0 ? rows.slice(0, args.limit) : rows;
}

function dayArg(v: unknown, name: string): IsoDate | null {
  if (v === undefined || v === null || v === '') return null;
  if (!isIsoDate(v)) throw new Error(`${name} must be a date as YYYY-MM-DD`);
  return v;
}

const money = (n: number) => +n.toFixed(2);

export async function callListSellOrders(
  sql: postgres.Sql,
  args: { status?: string; customer?: string; from?: string; to?: string; includeArchived?: boolean },
) {
  const status = typeof args.status === 'string' && args.status.trim() ? args.status.trim() : null;
  if (status && !KNOWN_STATUSES.has(status)) {
    throw new Error(`unknown status "${status}"; one of: ${[...KNOWN_STATUSES].join(', ')}`);
  }
  const customer = typeof args.customer === 'string' && args.customer.trim()
    ? `%${escapeLike(args.customer.trim().toLowerCase())}%`
    : null;
  const from = dayArg(args.from, 'from');
  const to = dayArg(args.to, 'to');
  const archivedFrag = args.includeArchived === true ? sql`TRUE` : sql`so.archived_at IS NULL`;

  // No LIMIT: the tool's promise is the whole list. Aggregated per order, so a
  // row is a few hundred bytes however many lines the order carries.
  const rows = await sql<Array<{
    id: string; status: string; notes: string | null; created_at: Date; updated_at: Date;
    done_at: Date | null; archived_at: Date | null; currency_code: string;
    customer_id: string; customer_name: string; customer_short: string | null; customer_region: string | null;
    product_count: number; qty: number; total_usd: number; native_total: number;
  }>>`
    SELECT so.id, so.status, so.notes, so.created_at, so.updated_at, so.done_at, so.archived_at,
           so.currency_code,
           c.id AS customer_id, c.name AS customer_name, c.short_name AS customer_short,
           c.region AS customer_region,
           COUNT(DISTINCT COALESCE(sol.product_no::text, sol.id::text))::int AS product_count,
           COALESCE(SUM(sol.qty), 0)::int AS qty,
           COALESCE(SUM(sol.qty * sol.unit_price), 0)::float AS total_usd,
           COALESCE(SUM(sol.qty * COALESCE(sol.source_unit_price, sol.unit_price)), 0)::float AS native_total
    FROM sell_orders so
    JOIN customers c ON c.id = so.customer_id
    LEFT JOIN sell_order_lines sol ON sol.sell_order_id = so.id
    WHERE ${archivedFrag}
      AND (${status}::text IS NULL OR so.status = ${status})
      AND (${customer}::text IS NULL
           OR LOWER(c.name) LIKE ${customer ?? ''}
           OR LOWER(COALESCE(c.short_name, '')) LIKE ${customer ?? ''})
      AND ${from === null ? sql`TRUE` : sql`so.created_at >= ${dayStart(sql, from)}`}
      AND ${to === null ? sql`TRUE`
        // The day after in SQL: addDays on 9999-12-31 spells a year Postgres can't parse.
        : sql`so.created_at < ((${to}::date + 1)::timestamp AT TIME ZONE ${REPORTING_TZ})`}
    GROUP BY so.id, c.id
    ORDER BY so.created_at DESC, so.id DESC
  `;
  return {
    count: rows.length,
    orders: rows.map(r => ({
      id: r.id, status: r.status,
      createdAt: r.created_at, updatedAt: r.updated_at, doneAt: r.done_at,
      archived: r.archived_at !== null,
      customer: { id: r.customer_id, name: r.customer_name, short: r.customer_short, region: r.customer_region ?? '' },
      currency: r.currency_code,
      productCount: r.product_count, qty: r.qty,
      totalUsd: money(r.total_usd), nativeTotal: money(r.native_total),
      notes: r.notes,
    })),
  };
}

export async function callGetSellOrder(sql: postgres.Sql, args: { id?: string }) {
  const id = typeof args.id === 'string' ? args.id.trim().toUpperCase() : '';
  if (!id) throw new Error('id is required, e.g. "SO-1234"');
  const head = (await sql<Array<{
    id: string; status: string; notes: string | null; created_at: Date; updated_at: Date;
    done_at: Date | null; archived_at: Date | null; close_reason_id: string | null;
    currency_code: string; fx_rate_to_usd: number; next_product_no: number;
    customer_id: string; customer_name: string; customer_short: string | null; customer_region: string | null;
  }>>`
    SELECT so.id, so.status, so.notes, so.created_at, so.updated_at, so.done_at, so.archived_at,
           so.close_reason_id, so.currency_code, so.fx_rate_to_usd::float AS fx_rate_to_usd,
           so.next_product_no,
           c.id AS customer_id, c.name AS customer_name, c.short_name AS customer_short,
           c.region AS customer_region
    FROM sell_orders so
    JOIN customers c ON c.id = so.customer_id
    WHERE so.id = ${id}
    LIMIT 1
  `)[0];
  if (!head) throw new Error(`sell order ${id} not found`);

  const [lines, meta] = await allLimited([
    () => sql<Array<{
      id: string; product_no: number | null; category: string; label: string; sub_label: string | null;
      part_number: string | null; condition: string | null; qty: number; unit_price: number;
      source_unit_price: number | null; warehouse_short: string | null; inventory_id: string | null;
      source_order_id: string | null; source_line_no: number | null;
    }>>`
      SELECT sol.id, sol.product_no, sol.category, sol.label, sol.sub_label, sol.part_number,
             sol.condition, sol.qty, sol.unit_price::float AS unit_price,
             sol.source_unit_price::float AS source_unit_price,
             w.short AS warehouse_short, sol.inventory_id,
             ol.order_id AS source_order_id, ${poLineNo(sql, 'ol')} AS source_line_no
      FROM sell_order_lines sol
      LEFT JOIN warehouses w ON w.id = sol.warehouse_id
      LEFT JOIN order_lines ol ON ol.id = sol.inventory_id
      WHERE sol.sell_order_id = ${id}
      ORDER BY ${sellLineOrder(sql, 'sol')}
    `,
    () => sql<Array<{ status: string; note: string | null; set_at: Date | null }>>`
      SELECT status, note, set_at FROM sell_order_status_meta
      WHERE sell_order_id = ${id}
      ORDER BY set_at NULLS LAST
    `,
  ] as const);

  const totalUsd = lines.reduce((a, l) => a + l.qty * l.unit_price, 0);
  const nativeTotal = lines.reduce((a, l) => a + l.qty * (l.source_unit_price ?? l.unit_price), 0);
  return {
    id: head.id, status: head.status,
    createdAt: head.created_at, updatedAt: head.updated_at, doneAt: head.done_at,
    archived: head.archived_at !== null,
    closeReason: head.close_reason_id,
    customer: {
      id: head.customer_id, name: head.customer_name, short: head.customer_short, region: head.customer_region ?? '',
    },
    currency: head.currency_code,
    fxRateToUsd: head.fx_rate_to_usd,
    notes: head.notes,
    lineCount: lines.length,
    qty: lines.reduce((a, l) => a + l.qty, 0),
    totalUsd: money(totalUsd),
    nativeTotal: money(nativeTotal),
    statusNotes: meta.filter(m => m.note).map(m => ({ status: m.status, note: m.note, at: m.set_at })),
    lines: lines.map(l => ({
      no: l.product_no,
      category: l.category, label: l.label, sub: l.sub_label, partNumber: l.part_number,
      condition: l.condition, qty: l.qty,
      unitPriceUsd: l.unit_price,
      nativeUnitPrice: l.source_unit_price ?? l.unit_price,
      lineTotalUsd: money(l.qty * l.unit_price),
      warehouse: l.warehouse_short,
      inventoryId: l.inventory_id, sourceOrderId: l.source_order_id, sourceLineNo: l.source_line_no,
    })),
  };
}

const DEFAULT_MCP_CUSTOMER = 'f30f98bc-09c7-4108-b083-c7d69cc9968c';

type CreateArgs = {
  customerId?: string;
  currency?: string;
  notes?: string;
  lines?: Array<{ inventoryId?: string; qty?: number; unitPrice?: number }>;
};

export async function callCreateSellOrderDraft(
  sql: postgres.Sql,
  args: CreateArgs,
  ctx: { source: string; actorUserId: string | null },
) {
  const lines = Array.isArray(args.lines) ? args.lines : [];
  if (lines.length === 0) throw new Error('at least one line required');

  const currency: SupportedCurrency = args.currency === undefined ? 'USD' : (args.currency as SupportedCurrency);
  if (!isSupportedCurrency(currency)) throw new Error('unsupported currency');

  // Validate the agent-supplied numerics up front with clean messages (the
  // sell_order_lines CHECK would otherwise surface as a generic 500).
  for (const l of lines) {
    if (!l.inventoryId) throw new Error('each line requires an inventoryId');
    if (!Number.isInteger(l.qty) || (l.qty as number) <= 0) throw new Error('qty must be a positive integer');
    if (!Number.isFinite(l.unitPrice) || (l.unitPrice as number) < 0) throw new Error('unitPrice must be >= 0');
  }

  // Derive descriptive fields from the referenced inventory lines — the agent
  // supplies only ids/qty/price, never the label/category snapshot. A plain
  // read here; createSellOrderDraft re-locks and re-validates sellability/qty
  // inside its transaction (authoritative).
  const ids = lines.map(l => l.inventoryId as string);
  const invRows = await sql<Array<InventoryAttrs & {
    id: string; part_number: string | null; warehouse_id: string | null;
  }>>`
    SELECT l.id, l.category, l.brand, l.capacity, l.generation, l.type,
           l.classification, l.rank, l.speed, l.interface, l.form_factor,
           l.description, l.part_number, l.condition,
           l.health::float AS health, l.rpm,
           COALESCE(l.warehouse_id, o.warehouse_id) AS warehouse_id
    FROM order_lines l
    JOIN orders o ON o.id = l.order_id
    WHERE l.id = ANY(${ids}::uuid[])
  `;
  const byId = new Map(invRows.map(r => [r.id, r]));

  const draftLines: DraftLineInput[] = lines.map(l => {
    const inv = byId.get(l.inventoryId as string);
    if (!inv) throw new Error(`inventory line ${l.inventoryId} not found`);
    return {
      inventoryId: inv.id,
      category: inv.category,
      label: inventoryLabel(inv) || inv.id.slice(0, 8),
      subLabel: inventorySpec(inv),
      partNumber: inv.part_number,
      qty: l.qty as number,
      unitPrice: l.unitPrice as number,
      warehouseId: inv.warehouse_id,
      condition: inv.condition,
    };
  });

  const customerId = args.customerId?.trim()
    || await getWorkspaceSetting<string>(sql, 'mcp.sellOrderCustomerId', DEFAULT_MCP_CUSTOMER);

  const result = await createSellOrderDraft(sql, {
    customerId,
    currency,
    notes: args.notes ?? null,
    lines: draftLines,
    actorUserId: ctx.actorUserId,
    source: ctx.source,
  });
  if (!result.ok) throw new Error(result.error);
  return {
    id: result.id, status: 'Draft', customerId: result.customerId, lineCount: result.lineCount,
    productCount: result.productCount, currency: result.currency,
  };
}
