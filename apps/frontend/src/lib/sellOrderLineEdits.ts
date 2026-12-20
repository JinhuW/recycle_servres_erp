// What an edit to one line of a sell-order draft means for the others. Pure —
// the page owns the draft.
import { lotWarehouse } from './sellOrderPack';

type PricedLine = { _cid: string; unitPrice: number };

/**
 * The lines a unit-price edit on `edited` sets. A product has one price, so an
 * edit reaches all of its lines, unless they already differ: units moved here
 * at another price are kept apart on purpose, and each is edited on its own.
 */
export function priceScope<L extends PricedLine>(
  lines: readonly L[], edited: ReadonlySet<string>, productOf: (l: L) => string,
): Set<string> {
  const scope = new Set(edited);
  const products = new Set(lines.filter(l => edited.has(l._cid)).map(productOf));
  for (const key of products) {
    const own = lines.filter(l => productOf(l) === key);
    if (new Set(own.map(l => l.unitPrice)).size === 1) for (const l of own) scope.add(l._cid);
  }
  return scope;
}

type LotLine = { _cid: string; inventoryId: string | null; qty: number; maxQty: number };

/** What the line may hold of its lot: the lot's free units, less what the
 *  order's other lines of the same lot already take. */
export function lotRoom(lines: readonly LotLine[], l: LotLine): number {
  const others = lines.reduce(
    (a, x) => (x._cid !== l._cid && x.inventoryId !== null && x.inventoryId === l.inventoryId ? a + x.qty : a), 0);
  return Math.max(0, l.maxQty - others);
}

/** A found lot of a product, as the server counts it: `free` is what it can
 *  still give this order, whether or not the order has a line for it. */
export type FoundLot = { inventoryId: string; free: number; note: string | null };

type FoundLine = LotLine & {
  sourceOrderId: string | null; sourceLineNo: number | null;
  warehouse: string | null; packWarehouse?: string | null;
  found?: unknown; foundLots?: FoundLot[];
};

const sameLot = (x: FoundLine, l: FoundLine): boolean =>
  x.sourceOrderId === l.sourceOrderId && x.sourceLineNo === l.sourceLineNo && lotWarehouse(x) === lotWarehouse(l);

// The product's found lots on the order, other than `l` itself. One can sit on
// two lines at two prices; its room counts once.
function foundSiblings<L extends FoundLine>(lines: readonly L[], l: L): L[] {
  return lines.filter(x => x._cid !== l._cid && x.found && x.inventoryId !== null && sameLot(x, l));
}

// The newest report on the draft: a dialog holds the line as it was when opened.
const reported = <L extends FoundLine>(lines: readonly L[], l: L): FoundLot[] =>
  (lines.find(x => x._cid === l._cid) ?? l).foundLots ?? [];

// Found lots with free units that the order has no line for: found for it and
// never saved, or found on the lot's own page.
function offOrder<L extends FoundLine>(lines: readonly L[], l: L): FoundLot[] {
  const on = new Set(lines.map(x => x.inventoryId));
  return reported(lines, l).filter(lot => lot.free > 0 && !on.has(lot.inventoryId));
}

/** Units already found for `l`'s product that this order can still take. They
 *  are used before asking to find more. */
export function foundSpare<L extends FoundLine>(lines: readonly L[], l: L): number {
  const siblings = foundSiblings(lines, l);
  return siblings
    .filter((x, i) => siblings.findIndex(s => s.inventoryId === x.inventoryId) === i)
    .reduce((a, x) => a + Math.max(0, lotRoom(lines, x) - x.qty), 0)
    + offOrder(lines, l).reduce((a, lot) => a + lot.free, 0);
}

/** `lines` with `n` of those units taken: on the order's found lines first, then
 *  on a line `make` builds for each lot that has none. */
export function fillFoundSpare<L extends FoundLine>(
  lines: L[], l: L, n: number, make: (l: L, lot: FoundLot, qty: number) => L,
): L[] {
  const ids = new Set(foundSiblings(lines, l).map(x => x._cid));
  let left = n;
  const filled = lines.reduce((now, x) => {
    if (!ids.has(x._cid) || left <= 0) return now;
    const take = Math.min(left, Math.max(0, lotRoom(now, x) - x.qty));
    left -= take;
    return take ? now.map(y => (y._cid === x._cid ? { ...y, qty: y.qty + take } : y)) : now;
  }, lines);
  const added: L[] = [];
  for (const lot of offOrder(lines, l)) {
    const take = Math.min(left, lot.free);
    if (take <= 0) break;
    left -= take;
    added.push(make(l, lot, take));
  }
  return added.length ? [...filled, ...added] : filled;
}

/** The free units the server last reported for the product, sent back with a
 *  find so it can tell a repeat from a new one. Its own figure, not one worked
 *  out here: a different sum would be refused every time. */
export function knownFoundFree<L extends FoundLine>(lines: readonly L[], l: L): number {
  return reported(lines, l).reduce((a, lot) => a + lot.free, 0);
}

/** `lines` with a newer report of the product's found lots. */
export function withFoundLots<L extends FoundLine>(lines: L[], l: L, foundLots: FoundLot[]): L[] {
  const free = new Map(foundLots.map(lot => [lot.inventoryId, lot.free]));
  return lines.map(x => (x.inventoryId !== null && sameLot(x, l)
    ? { ...x, foundLots, maxQty: free.get(x.inventoryId) ?? x.maxQty } : x));
}
