import type { OrderLine } from '../../../lib/types';
import { partQuestionKey } from '../../../lib/ramPartQuestion';
import type { Line } from './line';

// A PO line being edited in the drawer: the shared `Line` plus the original DB
// id (when the line came from the server). `Line._dirty` scopes the PATCH to
// what changed. `_loadedQty` is the bought qty the page loaded the line with.
export type EditLine = Line & { _id?: string; _loadedQty?: number };

// `i` is the line's place in the order's list, for an older backend that sends
// no # — its lines came in # order.
export function orderLineToEditLine(l: OrderLine, i?: number): EditLine {
  const line: EditLine = {
    _cid:           crypto.randomUUID(),
    _id:            l.id,
    _loadedQty:     l.qty,
    no:             l.no ?? (i != null ? i + 1 : undefined),
    category:       l.category,
    photos:         l.photos ?? [],
    brand:          l.brand ?? undefined,
    capacity:       l.capacity ?? undefined,
    type:           l.type ?? undefined,
    generation:     l.generation ?? undefined,
    classification: l.classification ?? undefined,
    rank:           l.rank ?? undefined,
    speed:          l.speed ?? undefined,
    interface:      l.interface ?? undefined,
    formFactor:     l.formFactor ?? undefined,
    description:    l.description ?? undefined,
    itemType:      l.itemType ?? undefined,
    partNumber:     l.partNumber ?? undefined,
    serialNumber:   l.serialNumber ?? undefined,
    chipNumber:     l.chipNumber ?? undefined,
    condition:      l.condition,
    qty:            l.qty,
    // An unpriced line (purchaser raised it, manager prices it at Reviewing)
    // opens the drawer blank rather than with a 0 to clear first.
    unitCost:       l.unitCost || '',
    sellPrice:      l.sellPrice ?? undefined,
    scanImageId:    l.scanImageId ?? undefined,
    scanImageUrl:   l.scanImageUrl ?? undefined,
    health:         l.health,
    rpm:            l.rpm,
  };
  // A disagreement the line was saved with was that save's to ask about, so
  // an edit here asks only when it changes one or adds one.
  line._partKept = partQuestionKey(line);
  return line;
}

// A loaded line's qty goes only when it changed, with the qty it was changed
// from: the server refuses one it can't tell apart from a page that loaded
// before a sale took units off the line.
function qtyPatch(l: EditLine): { qty?: number; expectQty?: number } {
  const qty = Number(l.qty) || 0;
  if (l._loadedQty === undefined) return { qty };
  return qty === l._loadedQty ? {} : { qty, expectQty: l._loadedQty };
}

export function editLineToPatch(l: EditLine, status?: string) {
  const sp = l.sellPrice;
  return {
    id:             l._id!,
    status,
    // Sent so a recategorisation made in the drawer survives Save. Without it
    // the backend keeps the stored category and silently drops the change.
    category:       l.category,
    sellPrice:      sp == null || sp === '' ? null : Number(sp),
    ...qtyPatch(l),
    unitCost:       Number(l.unitCost) || 0,
    brand:          l.brand ?? null,
    capacity:       l.capacity ?? null,
    type:           l.type ?? null,
    generation:     l.generation ?? null,
    classification: l.classification ?? null,
    rank:           l.rank ?? null,
    speed:          l.speed ?? null,
    interface:      l.interface ?? null,
    formFactor:     l.formFactor ?? null,
    description:    l.description ?? null,
    itemType:      l.itemType ?? null,
    partNumber:     l.partNumber ?? null,
    serialNumber:   l.serialNumber ?? null,
    chipNumber:     l.chipNumber ?? null,
    condition:      l.condition,
    health:         l.health ?? null,
    rpm:            l.rpm ?? null,
    // A scan performed in the drawer must survive Save; null keeps the stored
    // value. These two stay COALESCE on the backend because orderLineToEditLine
    // never copies scanConfidence. Every spec field above is echoed with its
    // current value, and there a null clears the column.
    scanImageId:    l.scanImageId ?? null,
    scanConfidence: l.scanConfidence ?? null,
  };
}

// The new-PO page's saved lines edited since their save, as updates by id —
// the same shape the edit page sends. No status: the server keeps the stage's.
export function savedLineEdits(lines: readonly Line[]): ReturnType<typeof editLineToPatch>[] {
  return lines
    .filter(l => l._confirmed && l._dbId && l._dirty)
    .map(l => editLineToPatch({ ...l, _id: l._dbId! }));
}
