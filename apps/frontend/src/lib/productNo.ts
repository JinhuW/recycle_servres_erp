type Translate = (key: string, vars?: Record<string, string | number>) => string;

type Named = { no?: number | null; partNumber?: string | null; description?: string | null };

// How a message names a PO product: its # once saved — the server gives it on
// save and never changes it. A product not saved yet has no #; the # column
// counts those rows *new 1*, *new 2*… (`newNo`, from newOrdinals), so the
// message says that number, and what the product is: two new rows of one part
// read apart.
export function lineRef(l: Named, t: Translate, newNo?: number | null): string {
  if (l.no != null) return `#${l.no}`;
  const name = (l.partNumber ?? '').trim() || (l.description ?? '').trim();
  if (newNo != null) return name ? t('lineRefNewNNamed', { n: newNo, name }) : t('lineRefNewN', { n: newNo });
  return name ? t('lineRefNewNamed', { name }) : t('lineRefNew');
}

// Each line's place among the unsaved ones, 1-based, in list order — what the
// # column shows for them — and null for a saved line.
export function newOrdinals(lines: ReadonlyArray<{ no?: number | null }>): (number | null)[] {
  let n = 0;
  return lines.map((l) => (l.no != null ? null : ++n));
}

// How many products a PO's lines are: one per #, since a partial transfer's
// clone repeats its source's #. A line not saved yet is a product of its own.
export function productCount(lines: ReadonlyArray<{ no?: number | null }>): number {
  const nos = new Set<number>();
  let unsaved = 0;
  for (const l of lines) {
    if (l.no != null) nos.add(l.no);
    else unsaved += 1;
  }
  return nos.size + unsaved;
}

// A partial transfer's clone keeps its source's #, so two lots of one product
// can both read "PO-1347 #1". Where they sit side by side, each such lot gets a
// letter in the order it was made — "#1a" the source, "#1b" the clone — and a
// lot whose # is its own keeps no letter.
export function splitLotLetters(
  lots: ReadonlyArray<{ id: string; order_id: string; po_line_no?: number | null; created_at: string }>,
): Map<string, string> {
  const byNo = new Map<string, { id: string; created_at: string }[]>();
  for (const l of lots) {
    if (l.po_line_no == null) continue;
    const k = `${l.order_id}#${l.po_line_no}`;
    byNo.set(k, [...(byNo.get(k) ?? []), l]);
  }
  const out = new Map<string, string>();
  for (const same of byNo.values()) {
    if (same.length < 2) continue;
    [...same].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
      .forEach((l, i) => out.set(l.id, i < 26 ? String.fromCharCode(97 + i) : String(i + 1)));
  }
  return out;
}
