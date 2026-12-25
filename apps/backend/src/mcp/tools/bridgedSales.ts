// Sell-order reads the hand-written tools in sellOrders.ts don't cover, read through the SPA's own GET routes (sellorder:read).
// See bridgeKit.ts for the helpers and docs/superpowers/plans/2026-12-05-mcp-full-coverage.md
// for which routes belong here.

import { segment } from '../bridge';
import { type BridgedTool, B, OFFSET_ARG, S, flag, offsetArg, sliceBySize, str, tool } from './bridgeKit';

type OrderLine = {
  id: string; no: number; category: string | null; label: string | null; sub: string | null;
  partNumber: string | null; condition: string | null; qty: number; packWarehouse: string | null;
  sourceOrderId: string | null; sourceLineNo: number | null;
};
type PackLine = { lineId: string; serialNumber: string | null; counted: number; packedAt: string | null };

const UNASSIGNED = 'Unassigned';

export const SALES_TOOLS: BridgedTool[] = [
  tool('sellorder:read', 'get_sell_order_stats', 'Sell order stats',
    'Sell orders per status, as the Sell orders inbox tiles show them: `byStatus` maps each status to { count, ' +
    'revenue }, revenue being the sum of qty × unit price over the orders\' lines in USD (as priced, not realized; ' +
    'use get_dashboard for realized revenue and profit). Archived orders are left out unless includeArchived.',
    { includeArchived: B('include archived orders') },
    (r, a) => r.get('/api/sell-orders/stats', { includeArchived: flag(a, 'includeArchived', 'true') })),

  tool('sellorder:read', 'get_sell_order_history', 'Sell order history',
    'The audit trail of one sell order, oldest first: `events`, each with id, kind (e.g. created, status_changed, ' +
    'line_edited, meta_changed), detail (what changed; customer ids resolved to names), createdAt and actor ' +
    '{ id, name, initials } (null for system changes). kind keeps only events of that kind. A long trail comes in ' +
    'parts: `total`, `count` and `complete` say how much came back; when `complete` is false, call again with ' +
    'offset = nextOffset for the rest.',
    {
      id: S('sell order id, e.g. "SO-1234"'),
      kind: S('only events of this kind, e.g. "status_changed"'),
      offset: OFFSET_ARG,
    },
    async (r, a) => {
      // A busy order's trail outgrows one answer, so it is paged rather than refused.
      const { events, ...rest } = await r.get(`/api/sell-orders/${segment(a.id, 'id')}/events`, {}, { cap: false });
      const kind = str(a, 'kind');
      const rows = (events as Array<{ kind: string }>).filter(e => !kind || e.kind === kind);
      return sliceBySize(rest, 'events', rows, offsetArg(a));
    }, ['id']),

  tool('sellorder:read', 'get_sell_order_packing_list', 'Sell order packing list',
    'What to pack for one sell order, per warehouse the lots are in now (warehouses A to Z, "Unassigned" last), ' +
    'with Pack mode\'s progress. The same lines as the packing-list spreadsheet, one row per order line rather ' +
    'than folded by product; lines held at qty 0 are left out. Each line has lineId, no (the product # the packer ' +
    'labels with), category, label, sub, partNumber, condition, qty, sourceOrderId and sourceLineNo (the PO and ' +
    'its line), serialNumber, counted, packed and packedAt. groupBy "po" splits each warehouse by PO. Also returns ' +
    'totals: lines, units, packedLines. No prices: use get_sell_order for those.',
    {
      id: S('sell order id, e.g. "SO-1234"'),
      groupBy: S('split each warehouse by source PO', { enum: ['warehouse', 'po'] }),
      warehouse: S('only this warehouse (its short name), or "Unassigned"'),
    },
    async (r, a) => {
      const id = segment(a.id, 'id');
      const { order } = await r.get(`/api/sell-orders/${id}`);
      const pack = await r.get(`/api/sell-orders/${id}/pack`);
      const packed = new Map<string, PackLine>((pack.lines as PackLine[]).map(p => [p.lineId, p]));
      const only = str(a, 'warehouse');
      const byPo = str(a, 'groupBy') === 'po';

      const live = (order.lines as OrderLine[]).filter(l => l.qty > 0);
      if (live.length === 0) throw new Error('there is nothing to pack: no product on this order is above 0');
      const rows = live
        .map(l => ({ l, warehouse: l.packWarehouse || UNASSIGNED }))
        .filter(x => !only || x.warehouse === only);
      if (only && rows.length === 0) throw new Error(`no products in warehouse ${only} on this order`);

      const groups = new Map<string, { warehouse: string; po?: string | null; lines: unknown[] }>();
      for (const { l, warehouse } of rows) {
        const key = byPo ? `${warehouse}\u0000${l.sourceOrderId ?? ''}` : warehouse;
        if (!groups.has(key)) groups.set(key, { warehouse, ...(byPo ? { po: l.sourceOrderId } : {}), lines: [] });
        const p = packed.get(l.id);
        groups.get(key)!.lines.push({
          lineId: l.id, no: l.no, category: l.category, label: l.label, sub: l.sub, partNumber: l.partNumber,
          condition: l.condition, qty: l.qty, sourceOrderId: l.sourceOrderId, sourceLineNo: l.sourceLineNo,
          serialNumber: p?.serialNumber ?? null, counted: p?.counted ?? 0,
          packed: !!p?.packedAt, packedAt: p?.packedAt ?? null,
        });
      }
      const rank = (w: string) => (w === UNASSIGNED ? '￿' : w);
      const ordered = [...groups.values()].sort((x, y) =>
        rank(x.warehouse).localeCompare(rank(y.warehouse)) || String(x.po ?? '').localeCompare(String(y.po ?? '')));
      return {
        id: order.id, status: order.status, customer: order.customer?.name ?? null,
        totals: {
          lines: rows.length,
          units: rows.reduce((n, x) => n + x.l.qty, 0),
          packedLines: rows.filter(x => !!packed.get(x.l.id)?.packedAt).length,
        },
        groups: ordered,
      };
    }, ['id']),
];
