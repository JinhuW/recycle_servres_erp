// What an edit to one line of a sell-order draft means for the others. Pure —
// the page owns the draft.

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
