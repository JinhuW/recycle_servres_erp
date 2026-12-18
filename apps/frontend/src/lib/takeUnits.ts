// Which lots a number of units comes from when nobody wants to name the POs:
// a sell order sells its oldest stock first, so units moving to another order
// leave from the oldest PO, and units going back to stock from the newest.

type AgedLine = {
  qty: number;
  sourceOrderId?: string | null;
  sourceLineNo?: number | null;
  // Units found beyond the lot they carry the # of.
  found?: unknown;
};

// PO numbers are drawn in order, so the number is the age. A hand-typed line
// has no PO and goes last.
export function byPoAge<T extends AgedLine>(lines: readonly T[]): T[] {
  return [...lines].sort((a, b) => {
    const pa = a.sourceOrderId ?? null;
    const pb = b.sourceOrderId ?? null;
    if (pa !== pb) {
      if (pa === null) return 1;
      if (pb === null) return -1;
      return pa.localeCompare(pb, undefined, { numeric: true });
    }
    return (a.sourceLineNo ?? Infinity) - (b.sourceLineNo ?? Infinity) || Number(!!a.found) - Number(!!b.found);
  });
}

export type Taken<T> = { line: T; take: number };

// Every line, oldest first, with what `n` units take from it.
export function takeUnits<T extends AgedLine>(
  lines: readonly T[], n: number, from: 'oldest' | 'newest',
): Taken<T>[] {
  const out = byPoAge(lines).map(line => ({ line, take: 0 }));
  let left = n;
  for (const t of from === 'oldest' ? out : [...out].reverse()) {
    t.take = Math.max(0, Math.min(left, t.line.qty));
    left -= t.take;
  }
  return out;
}
