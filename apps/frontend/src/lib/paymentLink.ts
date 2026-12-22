// How far a bank payment sits from what an order still expects, for the
// Payments link picker. The payment is read unsigned: money out paying a PO
// and money in paying a sell order are both "the amount".

/** Within this many dollars the link goes through without asking: cents of
 *  rounding and a card fee are not a different order. */
export const LINK_TOLERANCE_USD = 1;

/** What the order still expects: its figure less what is already linked to it. */
export function dueOf(figure: number | null | undefined, linked = 0): number | null {
  if (figure == null) return null;
  return Math.round((figure - Math.max(0, linked)) * 100) / 100;
}

/** payment − due, in dollars to the cent. Positive when the bank paid more. */
export function linkGap(paymentAmount: number, due: number | null): number | null {
  if (due == null) return null;
  return (Math.round(Math.abs(paymentAmount) * 100) - Math.round(due * 100)) / 100;
}

export function needsLinkConfirm(gap: number | null): boolean {
  return gap != null && Math.abs(gap) > LINK_TOLERANCE_USD;
}

/**
 * Closest first. `pinned` rows (a transaction-id match, which is proof rather
 * than a guess) stay on top in the server's order; a row with no figure sinks.
 * Stable, so ties keep the server's ranking.
 */
export function rankByGap<T>(rows: T[], gapOf: (r: T) => number | null, pinned: (r: T) => boolean = () => false): T[] {
  const key = (r: T) => {
    const g = gapOf(r);
    return g == null ? Infinity : Math.abs(g);
  };
  return rows
    .map((r, i) => ({ r, i, p: pinned(r), k: key(r) }))
    .sort((a, b) => (a.p === b.p ? a.k - b.k || a.i - b.i : a.p ? -1 : 1))
    .map(x => x.r);
}
