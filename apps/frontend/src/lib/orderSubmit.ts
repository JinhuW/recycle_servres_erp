// Builds the request for finalizing a NEW purchase order from the review
// screen. The screen holds the product lines and nothing else: warehouse,
// payment, notes and fees are the PO page's folds' to ask, and the server
// gives a new PO its owner's default warehouse and Company payment. Sending
// any of that from here would restate an answer the user never gave — and
// did, once: a "first warehouse in the list" default written over the
// purchaser's own.
//
// Three cases:
//   - Finalizing a draft (`draftId` set): PATCH it, appending the lines that
//     weren't already autosaved and dropping the ones that were autosaved and
//     then deleted. With neither there is nothing to send — a PATCH moves no
//     lifecycle, so the caller just lands on the PO.
//   - No order yet: POST the whole thing. The draft row is only created by the
//     first line that can be persisted, so a session whose lines were all
//     held back (incomplete when saved) reaches submit with nothing to PATCH.
//     One atomic create is also the only shape that cannot leave an empty PO
//     behind when the lines turn out to be invalid.
import type { DraftLine } from './types';

export type SubmitState = {
  draftId?: string;
  lines: DraftLine[];
  // DB ids the draft held when this session opened it. What is missing from
  // `lines` at submit is what the user deleted after it had already autosaved,
  // and order_lines IS the inventory table — leave it and the PO ships stock
  // nobody bought.
  originalLineIds?: string[];
};

export type OrderSubmitRequest =
  | { kind: 'patch'; url: string; body: Record<string, unknown> }
  | { kind: 'create'; url: string; body: Record<string, unknown> }
  | { kind: 'noop' }
  | { kind: 'error'; message: string };

// New rows (and the new-draft path) carry status 'In Transit'. Also the wire
// shape of the phone's per-line autosave (PATCH /api/orders/:id).
export const toAddLine = (l: DraftLine) => ({
  category: l.category,
  brand: l.brand ?? null,
  capacity: l.capacity ?? null,
  generation: l.generation ?? null,
  type: l.type ?? null,
  classification: l.classification ?? null,
  rank: l.rank ?? null,
  speed: l.speed ?? null,
  interface: l.interface ?? null,
  formFactor: l.formFactor ?? null,
  description: l.description ?? null,
  // Required on an Other line — omitting it 400'd every autosave of one.
  itemType: l.itemType ?? null,
  partNumber: l.partNumber ?? null,
  serialNumber: l.serialNumber ?? null,
  chipNumber: l.chipNumber ?? null,
  condition: l.condition ?? 'Pulled — Tested',
  qty: Number(l.qty) || 1,
  unitCost: Number(l.unitCost) || 0,
  // The purchaser's projected sell price, set at intake. Omitted here until
  // now, so pricing done on the capture screen was silently discarded.
  sellPrice: l.sellPrice == null ? null : Number(l.sellPrice),
  health: l.health ?? null,
  rpm: l.rpm ?? null,
  status: 'In Transit' as const,
  scanImageId: l.scanImageId ?? null,
  scanConfidence: l.scanConfidence ?? null,
});

export function buildOrderSubmit(state: SubmitState): OrderSubmitRequest {
  if (!state.draftId) {
    if (!state.lines.length) {
      return { kind: 'error', message: 'Add at least one product before submitting.' };
    }
    return {
      kind: 'create',
      url: '/api/orders',
      body: { lines: state.lines.map(toAddLine) },
    };
  }
  // Only send lines that weren't already autosaved to the draft (confirmed
  // lines were written when the user saved each one — avoid double-insert).
  // Lines the user deleted after they autosaved are still in the draft and
  // have to be named, or they ship as stock nobody bought.
  const unconfirmed = state.lines.filter(l => !l._confirmed);
  // A line saved earlier whose later edit failed to save: it already has a
  // row, so it is an update by id, never a second insert — and never
  // dropped, which is what filtering on `_confirmed` alone did.
  const dirty = state.lines.filter(l => l._confirmed && l._dirty && l.id);
  const survivingIds = new Set(state.lines.filter(l => l.id).map(l => l.id));
  const removed = (state.originalLineIds ?? []).filter(id => !survivingIds.has(id));
  if (!unconfirmed.length && !removed.length && !dirty.length) return { kind: 'noop' };
  return {
    kind: 'patch',
    url: '/api/orders/' + state.draftId,
    body: {
      ...(unconfirmed.length ? { addLines: unconfirmed.map(toAddLine) } : {}),
      ...(dirty.length ? {
        lines: dirty.map(l => {
          // Omit status, as the autosave does: the backend keeps the row's.
          const { status: _status, ...fields } = toAddLine(l);
          // The bought qty it was edited from: a reverted draft can hold a
          // partly sold line, whose new qty the server can't read without it.
          return { id: l.id, ...fields, ...(l._savedQty !== undefined ? { expectQty: l._savedQty } : {}) };
        }),
      } : {}),
      ...(removed.length ? { removeLineIds: removed } : {}),
    },
  };
}
