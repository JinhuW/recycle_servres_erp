import type postgres from 'postgres';
import type { Sql } from 'postgres';
import { nextHumanId } from '../lib/id-seq';
import { claimHolders, committedClaimsByLine, isSellableLineStatus } from '../lib/sellCommitment';
import { writeSellOrderEvent } from './sellOrderAudit';
import { assignSellProductNos } from './sellOrderNumbers';
import {
  convertToUsd, getLatestRateToUsd, type FxLookup, type SupportedCurrency,
} from '../lib/fx';

export type SellLine = { inventoryId?: string | null; qty: number };

// Validate every inventory-backed line of a sell order. MUST run inside the
// caller's transaction: each source row is locked FOR UPDATE so a concurrent
// sell order cannot pass the same qty/sellability check and oversell (TOCTOU).
// `excludeOrderId` is the sell order being edited (so a PATCH may keep its own
// already-committed lines); null for a brand-new order. Returns a human error
// string, or null when every line is sellable.
//
// Also nets out the units other sell orders have already committed
// (COMMITTED_SELL_STATUSES — Draft rivals are allowed, they're only proposals).
// A commitment reserves the quantity it named, not the whole lot, so 20 sold
// out of 100 still leaves 80 for the next order; only demand past the
// remainder is refused.
export async function validateSellLines(
  tx: postgres.TransactionSql,
  lines: SellLine[],
  excludeOrderId: string | null,
): Promise<string | null> {
  return (await checkSellLines(tx, lines, excludeOrderId))?.msg ?? null;
}

// A line asking for units other orders already hold. The editor puts this on
// the line it belongs to, in the viewer's language; the message is for the
// callers that only print.
export type SellLineConflict = {
  inventoryId: string; requested: number; free: number; committed: number;
  sellOrderId: string | null; ebayListingId: string | null;
};
export type SellLineRefusal = { msg: string; conflict?: SellLineConflict };

/** validateSellLines, saying which line ran into others' commitments. */
export async function checkSellLines(
  tx: postgres.TransactionSql,
  lines: SellLine[],
  excludeOrderId: string | null,
): Promise<SellLineRefusal | null> {
  const refuse = (msg: string | null) => (msg === null ? null : { msg });
  // Keyed lower-case: two spellings of one uuid are one lot, and summed apart
  // each would pass the cap on its own.
  const demand = new Map<string, number>();
  const held = new Set<string>();
  for (const l of lines) {
    if (!l.inventoryId) continue;
    const lot = l.inventoryId.toLowerCase();
    // A manual line reserves nothing, and neither does one held at 0 — which
    // is how a line whose lot has since gone stays on the order with its #.
    // Its lot is still locked: a PO edit deleting it mid-save would otherwise
    // fail the insert's FK.
    if (l.qty === 0) { held.add(lot); continue; }
    demand.set(lot, (demand.get(lot) ?? 0) + l.qty);
  }
  if (demand.size === 0 && held.size === 0) return refuse(null);
  // One statement, in id order: two orders naming the same lines in a
  // different order would otherwise each hold one row while waiting on the
  // other's, and Postgres would abort one of them as a deadlock.
  const ids = [...new Set([...demand.keys(), ...held])].sort();
  const locked = await tx<{
    id: string; order_id: string; product_no: number; qty: number; status: string; archived_at: string | null;
  }[]>`
    SELECT l.id, l.order_id, l.product_no, l.qty, l.status, o.archived_at
    FROM order_lines l JOIN orders o ON o.id = l.order_id
    WHERE l.id = ANY(${ids}::uuid[])
    ORDER BY l.id
    FOR UPDATE OF l
  `;
  const byId = new Map(locked.map(r => [r.id.toLowerCase(), r]));
  for (const lot of held) {
    if (!byId.has(lot)) return refuse(`inventory lot ${lot} not found — reload the order`);
  }
  if (demand.size === 0) return refuse(null);
  // Read after the locks, so no rival can commit units in between.
  const claims = await committedClaimsByLine(tx, [...demand.keys()], { excludeOrderId });
  for (const [inventoryId, qty] of demand) {
    const inv = byId.get(inventoryId);
    const claim = claims.get(inventoryId);
    // Every way a lot came up short carries the conflict, so the take dialog
    // can mark the line and say so plainly instead of echoing the message.
    const short = (msg: string, free: number) => ({
      msg,
      conflict: {
        inventoryId: inv?.id ?? inventoryId, requested: qty, free: Math.max(0, free), committed: claim?.qty ?? 0,
        sellOrderId: claim?.sellOrderId ?? null, ebayListingId: claim?.ebayListingId ?? null,
      },
    });
    if (!inv) return short(`inventory lot ${inventoryId} not found`, 0);
    // Named the way the PO page and the sell order show it.
    const ref = `${inv.order_id} #${inv.product_no}`;
    if (!isSellableLineStatus(inv.status))
      return short(`${ref} is not sellable (status=${inv.status})`, 0);
    if (inv.archived_at !== null) return short(`${ref} is on an archived order`, 0);
    const remaining = inv.qty - (claim?.qty ?? 0);
    if (qty > inv.qty) return short(`qty ${qty} exceeds inventory available ${inv.qty} on ${ref}`, remaining);
    if (claim && qty > remaining) {
      const name = claim.partNumber
        ? `${claim.label} (${claim.partNumber})`
        : claim.label ?? ref;
      return short(`qty ${qty} exceeds the ${remaining} left of ${name}`
        + ` — ${claim.qty} already committed to ${claimHolders(claim)}`, remaining);
    }
  }
  return null;
}

export type DraftLineInput = {
  inventoryId?: string | null;
  category: string;
  label: string;
  subLabel?: string | null;
  partNumber?: string | null;
  qty: number;
  unitPrice: number;            // NATIVE currency
  warehouseId?: string | null;
  condition?: string | null;
};

export type CreateDraftInput = {
  customerId: string;
  currency: SupportedCurrency;
  notes?: string | null;
  lines: DraftLineInput[];
  actorUserId: string | null;   // null for client_credentials MCP clients
  source: string;               // 'manager' | `mcp:<clientId>`
};

export type CreateDraftResult =
  | { ok: true; id: string; customerId: string; lineCount: number; productCount: number; currency: SupportedCurrency }
  | { ok: false; error: string; conflict?: SellLineConflict };

// One sell_order_lines INSERT, shared by createSellOrderDraft and the sell-order
// routes so the column list lives in one place. Callers pass the already
// USD-converted unit price plus the source-currency snapshot (all null for USD).
export interface SellOrderLineInsert {
  inventoryId: string | null;
  category: string;
  label: string;
  subLabel: string | null;
  partNumber: string | null;
  qty: number;
  unitPriceUsd: number;
  warehouseId: string | null;
  condition: string | null;
  position: number;
  sourceCurrency: string | null;
  sourceUnitPrice: number | null;
  sourceFxRate: number | null;
  // The product's # when the line continues one already on the order; null
  // for a new product, which assignSellProductNos numbers after the insert.
  productNo: number | null;
  // What the release before 0170 numbered by; see appendBatches.
  appendBatch: number | null;
}

export async function insertSellOrderLine(
  tx: postgres.TransactionSql,
  sellOrderId: string,
  line: SellOrderLineInsert,
): Promise<void> {
  await tx`
    INSERT INTO sell_order_lines
      (sell_order_id, inventory_id, category, label, sub_label, part_number,
       qty, unit_price, warehouse_id, condition, position,
       source_currency, source_unit_price, source_fx_rate_to_usd, product_no, append_batch)
    VALUES
      (${sellOrderId}, ${line.inventoryId}, ${line.category}, ${line.label},
       ${line.subLabel}, ${line.partNumber},
       ${line.qty}, ${line.unitPriceUsd},
       ${line.warehouseId}, ${line.condition}, ${line.position},
       ${line.sourceCurrency}, ${line.sourceUnitPrice}, ${line.sourceFxRate},
       ${line.productNo}, ${line.appendBatch})
  `;
}

// Shared draft-creation path used by POST /api/sell-orders and the
// create_sell_order_draft MCP tool. Resolves the FX snapshot BEFORE opening the
// transaction (getLatestRateToUsd may do an outbound fetch on a cold cache;
// holding the id-counter + inventory locks across it would serialize all
// sell-order creation).
export async function createSellOrderDraft(
  sql: Sql,
  input: CreateDraftInput,
): Promise<CreateDraftResult> {
  const fx = await getLatestRateToUsd(sql, input.currency);
  return sql.begin((tx) => createSellOrderDraftTx(tx, input, fx));
}

// The same, inside the caller's transaction: lock-validates lines, then
// allocates the id, inserts the header + lines + a 'created' audit event. A
// confirmed eBay sale creates its order here, under the listing's lock.
export async function createSellOrderDraftTx(
  tx: postgres.TransactionSql,
  input: CreateDraftInput,
  fx: FxLookup,
): Promise<CreateDraftResult> {
  const isNonUsd = input.currency !== 'USD';
  // Validated before the id is drawn: a refusal still commits the caller's
  // tx, so a counter bumped first would stay bumped and every refused create
  // would leave a hole in the SO numbering.
  const err = await checkSellLines(tx, input.lines, null);
  if (err) return { ok: false, error: err.msg, ...(err.conflict ? { conflict: err.conflict } : {}) };
  const nextId = await nextHumanId(tx, 'SO', 'SO');
  await tx`
    INSERT INTO sell_orders (id, customer_id, status, notes, created_by,
                             currency_code, fx_rate_to_usd, fx_source)
    VALUES (${nextId}, ${input.customerId}, 'Draft', ${input.notes ?? null}, ${input.actorUserId},
            ${input.currency}, ${fx.rate}, ${fx.source})
  `;
  for (let i = 0; i < input.lines.length; i++) {
    const l = input.lines[i];
    const unitPriceUsd = isNonUsd ? convertToUsd(l.unitPrice, fx.rate) : l.unitPrice;
    await insertSellOrderLine(tx, nextId, {
      inventoryId: l.inventoryId ?? null,
      category: l.category,
      label: l.label,
      subLabel: l.subLabel ?? null,
      partNumber: l.partNumber ?? null,
      qty: l.qty,
      unitPriceUsd,
      warehouseId: l.warehouseId ?? null,
      condition: l.condition ?? null,
      position: i,
      sourceCurrency: isNonUsd ? input.currency : null,
      sourceUnitPrice: isNonUsd ? l.unitPrice : null,
      sourceFxRate: isNonUsd ? fx.rate : null,
      productNo: null,
      appendBatch: null,
    });
  }
  // Numbered once, in packing-list order, and never again.
  await assignSellProductNos(tx, nextId);
  // Products, by # — lots of one product share it.
  const [{ products }] = await tx<{ products: number }[]>`
    SELECT COUNT(DISTINCT product_no)::int AS products FROM sell_order_lines WHERE sell_order_id = ${nextId}`;
  await writeSellOrderEvent(tx, nextId, input.actorUserId, 'created', {
    source: input.source,
    status: 'Draft',
    lineCount: input.lines.length,
    productCount: products,
    customerId: input.customerId,
    currency: input.currency,
    fxRateToUsd: fx.rate,
    fxSource: fx.source,
  });
  return {
    ok: true, id: nextId, customerId: input.customerId, lineCount: input.lines.length,
    productCount: products, currency: input.currency,
  };
}
