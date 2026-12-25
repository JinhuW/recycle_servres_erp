// A sell order's money as the list and the order page read it, and the small
// sums the take picker, after-sales and Send to eBay quote before saving.

/** What GET /api/sell-orders and /:id carry as `money`. */
export type SellOrderMoney = {
  /** In the order's currency; null when the viewer reads neither payment book. */
  received: number | null;
  /** Null before it ships, and when received is unknown. */
  balanceDue: number | null;
  doneUnpaid: boolean;
  costUsd: number | null;
  marginPct: number | null;
  profitUsd: number | null;
};

// Once goods have left, products, prices, customer and currency change only
// as an amendment with a reason; the API enforces the same set.
export const STAGE_LOCKED_STATUSES: ReadonlySet<string> = new Set(['Shipped', 'Awaiting payment']);

/** A profit or margin's colour: a loss reads red, a gain green, nothing neutral. */
export function signColor(n: number | null | undefined): string | undefined {
  if (n == null || Math.abs(n) < 0.005) return undefined;
  return n > 0 ? 'var(--pos)' : 'var(--neg)';
}

/** Where a balance stands, worded and toned: a part payment is not an error. */
export function balanceState(due: number): { key: 'soMoneyRemaining' | 'soMoneyPaidInFull' | 'soMoneyOverpaid'; tone: 'warn' | 'pos' | 'info'; amount: number } {
  if (Math.abs(due) < 0.005) return { key: 'soMoneyPaidInFull', tone: 'pos', amount: 0 };
  if (due > 0) return { key: 'soMoneyRemaining', tone: 'warn', amount: due };
  return { key: 'soMoneyOverpaid', tone: 'info', amount: -due };
}

/** Units of a lot no committed order or live listing holds. */
export const freeUnits = (qty: number, committed: number | null | undefined) =>
  Math.max(0, qty - (committed ?? 0));

/** The refusal POST /api/sell-orders gives a line other orders hold. */
export type SellLineConflict = {
  inventoryId: string; requested: number; free: number; committed: number;
  sellOrderId: string | null; ebayListingId: string | null;
};

export function readConflict(body: unknown): SellLineConflict | null {
  const b = body as { code?: unknown; conflict?: SellLineConflict } | null;
  return b?.code === 'committed_elsewhere' && b.conflict ? b.conflict : null;
}

type T = (key: string, vars?: Record<string, string | number>) => string;

export function conflictText(c: SellLineConflict, t: T): string {
  // Nobody else holds it: the lot itself came up short (sold, counted down,
  // moved out of stock).
  if (!c.sellOrderId && !c.ebayListingId) {
    return c.free > 0 ? t('sodConflictStockLine', { free: c.free }) : t('sodConflictGoneLine');
  }
  const holder = [
    c.sellOrderId && t('sodConflictHolderSo', { id: c.sellOrderId }),
    c.ebayListingId && t('sodConflictHolderEbay', { id: c.ebayListingId }),
  ].filter(Boolean).join(' + ');
  return t('sodConflictLine', { free: c.free, committed: c.committed, holder });
}

/** What a case's lines sold for, in dollars: the refund or discount it starts from. */
export function caseLinesValue(lines: readonly { qty: number; unitPrice: number }[]): number {
  return Math.round(lines.reduce((a, l) => a + l.qty * l.unitPrice, 0) * 100) / 100;
}

/**
 * What a listing nets if every unit sells at its price, after eBay's fee at
 * the rate recent sales paid and the units' cost. Null parts are unknown.
 */
export function ebayNet(o: { qty: number; price: number; unitCost: number | null; feeRate: number | null }) {
  const gross = o.qty * o.price;
  const fees = o.feeRate == null ? null : gross * o.feeRate;
  const cost = o.unitCost == null ? null : o.qty * o.unitCost;
  const net = fees == null || cost == null ? null : gross - fees - cost;
  const round = (n: number | null) => (n == null ? null : Math.round(n * 100) / 100);
  return {
    gross: round(gross)!, fees: round(fees), cost: round(cost), net: round(net),
    marginPct: net == null || gross <= 0 ? null : Math.round((net / gross) * 1000) / 10,
  };
}
