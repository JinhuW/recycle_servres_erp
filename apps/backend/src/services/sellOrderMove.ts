import { createHash } from 'node:crypto';
import type postgres from 'postgres';
import { convertToUsd, type FxLookup, type SupportedCurrency } from '../lib/fx';
import { retractUnpricedBids } from '../lib/sellOrderMarket';
import { clearLotPacks, prunePackRows } from '../routes/sellOrderPack';
import { writeSellOrderEvent } from './sellOrderAudit';
import {
  createSellOrderDraftTx, insertSellOrderLine, validateSellLines, type DraftLineInput,
} from './sellOrderCreate';
import { assignSellProductNos, healSellProductNos } from './sellOrderNumbers';

// The line set as the editor loaded it, which its save sends back: anything
// written to the lines since — Pack mode putting a short count on a line,
// a price adjust, another save — would otherwise be reverted by the rewrite
// without a word. A rewrite replaces every row, so its new ids change it too.
// Folded from the rows the caller already read, so the version can't describe
// a later state than the lines it went out with.
export type VersionedLine = { id: string; qty: number; unit_price: number; warehouse_id: string | null };
export function linesVersion(rows: readonly VersionedLine[]): string {
  const parts = rows
    .map(r => `${r.id}:${r.qty}:${r.unit_price}:${r.warehouse_id ?? ''}`)
    .sort();
  return createHash('sha1').update(parts.join(',')).digest('hex');
}

// A Done order's line set is the historical record of what was sold, and a
// Closed one is frozen until it is reopened to Draft.
export const STRUCTURE_LOCKED_STATUSES = new Set(['Done', 'Closed']);

// Once goods have left, what was sold and for how much is what the customer
// was invoiced: a change is an amendment, and it carries its reason into the
// history. Pack mode's counts stop at Packing, so only the editor, the price
// adjust and a move reach these.
export const AMEND_STATUSES = new Set(['Shipped', 'Awaiting payment']);
export const AMEND_REASON_MAX = 500;

/** The reason a request gave, trimmed; null when it gave none; undefined when it is unusable. */
export function parseAmendReason(v: unknown): string | null | undefined {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string') return undefined;
  const reason = v.trim();
  if (!reason) return null;
  return reason.length > AMEND_REASON_MAX ? undefined : reason;
}

export const amendRequiredMsg = (status: string) =>
  `this order is ${status}: say why you are amending it`;

// Thrown, never returned: by the time most of these are known the source has
// already given its units up, and a return would commit that.
export class MoveRefusal extends Error {
  constructor(readonly status: 400 | 404 | 409, msg: string, readonly code?: string) {
    super(msg);
  }
}

export type MoveInput = {
  sourceId: string;
  // Units to take off each source line. A 0 takes off a line held at 0.
  lines: { id: string; qty: number }[];
  linesVersion: string;
  to: { orderId: string } | { customerId: string };
  // One price for everything moved, in the source order's currency; each line
  // keeps its own without it.
  unitPrice: number | null;
  actorUserId: string;
  // Needed when either order is past Packing (AMEND_STATUSES).
  amendReason?: string | null;
};

type Head = {
  id: string; status: string; archived_at: string | null; currency_code: SupportedCurrency; fx_rate_to_usd: number;
};

type SourceLine = VersionedLine & {
  inventory_id: string | null; category: string; label: string; sub_label: string | null;
  part_number: string | null; condition: string | null; source_unit_price: number | null;
};

/**
 * Takes units off one open sell order and puts them on another, or on a new
 * Draft, all or nothing. `newOrderFx` is the source currency's rate, fetched
 * before the transaction, for an order this creates.
 */
export async function moveSellOrderLinesTx(
  tx: postgres.TransactionSql, input: MoveInput, newOrderFx: FxLookup | null,
): Promise<{ orderId: string; units: number }> {
  const { sourceId, actorUserId } = input;
  const existingId = 'orderId' in input.to ? input.to.orderId : null;
  if (existingId === sourceId) throw new MoveRefusal(400, 'pick a different sell order to move to');

  // Both headers in id order, so two opposite moves queue instead of deadlocking.
  const heads = await tx<Head[]>`
    SELECT id, status, archived_at, currency_code, fx_rate_to_usd::float AS fx_rate_to_usd
    FROM sell_orders WHERE id = ANY(${existingId ? [sourceId, existingId] : [sourceId]}::text[])
    ORDER BY id FOR UPDATE`;
  const source = heads.find(h => h.id === sourceId);
  const target = heads.find(h => h.id === existingId) ?? null;
  if (!source) throw new MoveRefusal(404, 'Not found');
  if (existingId && !target) throw new MoveRefusal(404, `sell order ${existingId} not found`);
  for (const h of target ? [source, target] : [source]) {
    if (STRUCTURE_LOCKED_STATUSES.has(h.status)) {
      throw new MoveRefusal(409, `cannot move products on or off ${h.id}: it is ${h.status}`);
    }
    if (h.archived_at !== null) throw new MoveRefusal(409, `cannot move products on or off ${h.id}: it is archived`);
    if (AMEND_STATUSES.has(h.status) && !input.amendReason) {
      throw new MoveRefusal(409, amendRequiredMsg(h.status), 'amend_required');
    }
  }
  for (const h of target ? [source, target] : [source]) {
    if (AMEND_STATUSES.has(h.status)) {
      await writeSellOrderEvent(tx, h.id, actorUserId, 'amended', { reason: input.amendReason, via: 'move' });
    }
  }

  const rows = await tx<SourceLine[]>`
    SELECT id, qty, unit_price::float AS unit_price, source_unit_price::float AS source_unit_price,
           warehouse_id, inventory_id, category, label, sub_label, part_number, condition
    FROM sell_order_lines WHERE sell_order_id = ${sourceId}`;
  if (linesVersion(rows) !== input.linesVersion) {
    throw new MoveRefusal(409,
      'the products on this order changed since you opened it — reload it and try again', 'lines_changed');
  }
  const byId = new Map(rows.map(r => [r.id, r]));
  const taken = input.lines.map(({ id, qty }) => {
    const line = byId.get(id);
    if (!line) throw new MoveRefusal(400, 'a product to move is not on this order');
    if (qty > line.qty) throw new MoveRefusal(400, `only ${line.qty} of ${line.label} on this order`);
    if (qty === 0 && line.qty > 0) throw new MoveRefusal(400, 'qty must be at least 1');
    return { line, qty };
  });
  const cleared = taken.filter(t => t.qty === t.line.qty).map(t => t.line.id);
  const moved = taken.filter(t => t.qty > 0);
  if (moved.length === 0) throw new MoveRefusal(400, 'nothing to move');
  if (moved.reduce((a, m) => a + m.qty, 0) === rows.reduce((a, r) => a + r.qty, 0)) {
    throw new MoveRefusal(409, 'a sell order needs at least one product — leave something on this one');
  }

  // The order of an eBay sale is the record of what that buyer bought, so a
  // move can't hand its units to someone else.
  const lots = moved.flatMap(m => (m.line.inventory_id ? [m.line.inventory_id] : []));
  const [onEbay] = await tx<{ id: string }[]>`
    SELECT el.id FROM ebay_sales es JOIN ebay_listings el ON el.id = es.listing_id
    WHERE es.sell_order_id = ${sourceId} AND es.status = 'Confirmed' AND el.inventory_id = ANY(${lots}::uuid[])
    LIMIT 1`;
  if (onEbay) {
    throw new MoveRefusal(409,
      `${sourceId} is the order of an eBay sale (${onEbay.id}), so the units sold there have to stay on it`);
  }

  // Off the source first: a committed source's own claim would otherwise count
  // against the order its units are moving to. In place, so every line that
  // stays keeps its row, # and price.
  await healSellProductNos(tx, sourceId);
  await clearLotPacks(tx, target ? [sourceId, target.id] : [sourceId], sourceId, taken.map(t => t.line.id));
  if (cleared.length) await tx`DELETE FROM sell_order_lines WHERE id = ANY(${cleared}::uuid[])`;
  for (const { line, qty } of moved) {
    if (qty < line.qty) await tx`UPDATE sell_order_lines SET qty = qty - ${qty} WHERE id = ${line.id}`;
  }

  const overrideUsd = input.unitPrice === null ? null
    : source.currency_code === 'USD' ? input.unitPrice : convertToUsd(input.unitPrice, source.fx_rate_to_usd);
  // The price in the order the units land on: untouched in the same currency,
  // through USD at that order's own rate in another.
  const nativeFor = (l: SourceLine, to: { currency_code: string; fx_rate_to_usd: number }): number => {
    if (to.currency_code === source.currency_code) return input.unitPrice ?? l.source_unit_price ?? l.unit_price;
    const usd = overrideUsd ?? l.unit_price;
    return to.currency_code === 'USD' ? usd : +(usd / to.fx_rate_to_usd).toFixed(2);
  };
  const toDraftLine = (l: SourceLine, qty: number, unitPrice: number): DraftLineInput => ({
    inventoryId: l.inventory_id, category: l.category, label: l.label, subLabel: l.sub_label,
    partNumber: l.part_number, qty, unitPrice, warehouseId: l.warehouse_id, condition: l.condition,
  });

  let orderId: string;
  if (target) {
    orderId = target.id;
    await addToOrder(tx, target, moved.map(m => toDraftLine(m.line, m.qty, nativeFor(m.line, target))));
  } else {
    const created = await createSellOrderDraftTx(tx, {
      customerId: (input.to as { customerId: string }).customerId,
      currency: source.currency_code,
      lines: moved.map(m => toDraftLine(m.line, m.qty, nativeFor(m.line, source))),
      actorUserId, source: 'manager',
    }, newOrderFx!);
    if (!created.ok) throw new MoveRefusal(409, created.error);
    orderId = created.id;
  }

  // Both orders now sell something else, so a negotiated total no longer
  // describes either (the same reset a line save makes).
  const touched = target ? [sourceId, orderId] : [sourceId];
  await tx`
    UPDATE sell_orders SET pre_adjust_native_total = NULL, adjusted_at = NULL, adjusted_by = NULL, updated_at = NOW()
    WHERE id = ANY(${touched}::text[])`;
  for (const id of touched) {
    await prunePackRows(tx, id);
    await retractUnpricedBids(tx, id);
  }

  const units = moved.reduce((a, m) => a + m.qty, 0);
  const landed = target ?? source;
  const lines = moved.map(m => ({
    inventoryId: m.line.inventory_id, label: m.line.label, partNumber: m.line.part_number, qty: m.qty,
    unitPrice: m.line.source_unit_price ?? m.line.unit_price, currency: source.currency_code,
    newUnitPrice: nativeFor(m.line, landed), newCurrency: landed.currency_code,
  }));
  await writeSellOrderEvent(tx, sourceId, actorUserId, 'lines_moved', { direction: 'out', otherOrderId: orderId, units, lines });
  await writeSellOrderEvent(tx, orderId, actorUserId, 'lines_moved', { direction: 'in', otherOrderId: sourceId, units, lines });
  return { orderId, units };
}

async function addToOrder(tx: postgres.TransactionSql, target: Head, incoming: DraftLineInput[]): Promise<void> {
  await healSellProductNos(tx, target.id);
  const held = await tx<{
    id: string; inventory_id: string | null; qty: number; native: number; condition: string | null;
    position: number; append_batch: number | null;
  }[]>`
    SELECT id, inventory_id, qty, COALESCE(source_unit_price, unit_price)::float AS native, condition,
           position, append_batch
    FROM sell_order_lines WHERE sell_order_id = ${target.id} ORDER BY position, id`;

  // Only the lots that are moving: a Draft may hold others that have since
  // sold, which is for whoever ships it to settle.
  const lots = new Set(incoming.flatMap(l => (l.inventoryId ? [l.inventoryId] : [])));
  const err = await validateSellLines(tx, [
    ...incoming,
    ...held.filter(h => h.inventory_id && lots.has(h.inventory_id)).map(h => ({ inventoryId: h.inventory_id, qty: h.qty })),
  ], target.id);
  if (err) throw new MoveRefusal(409, err);

  const isUsd = target.currency_code === 'USD';
  const money = (native: number) => ({
    usd: isUsd ? native : convertToUsd(native, target.fx_rate_to_usd),
    sourceCurrency: isUsd ? null : target.currency_code,
    sourceUnitPrice: isUsd ? null : native,
    sourceFxRate: isUsd ? null : target.fx_rate_to_usd,
  });
  let position = held.reduce((max, h) => Math.max(max, h.position), -1);
  // See appendBatches in routes/sellOrders.ts.
  const appendBatch = target.status === 'Draft' ? null
    : held.reduce((max, h) => Math.max(max, h.append_batch ?? 0), 0) + 1;
  for (const l of incoming) {
    const m = money(l.unitPrice);
    // One line per lot at one price. A line held at 0 has sold nothing at the
    // price it shows, so it takes the incoming one.
    const same = l.inventoryId ? held.find(h => h.inventory_id === l.inventoryId
      && h.condition === (l.condition ?? null) && (h.qty === 0 || h.native === l.unitPrice)) : undefined;
    if (same) {
      same.qty += l.qty;
      same.native = l.unitPrice;
      await tx`
        UPDATE sell_order_lines SET qty = ${same.qty}, unit_price = ${m.usd}, source_currency = ${m.sourceCurrency},
               source_unit_price = ${m.sourceUnitPrice}, source_fx_rate_to_usd = ${m.sourceFxRate}
        WHERE id = ${same.id}`;
      continue;
    }
    await insertSellOrderLine(tx, target.id, {
      inventoryId: l.inventoryId ?? null, category: l.category, label: l.label,
      subLabel: l.subLabel ?? null, partNumber: l.partNumber ?? null, qty: l.qty, unitPriceUsd: m.usd,
      warehouseId: l.warehouseId ?? null, condition: l.condition ?? null, position: ++position,
      sourceCurrency: m.sourceCurrency, sourceUnitPrice: m.sourceUnitPrice, sourceFxRate: m.sourceFxRate,
      productNo: null, appendBatch,
    });
  }
  await assignSellProductNos(tx, target.id);
}
