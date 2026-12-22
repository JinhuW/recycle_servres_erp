import type { Category, ScanResponse } from '../../../lib/types';
import type { LinePhoto } from '../../../lib/linePhotos';
import { serialIssue } from '@recycle-erp/shared';
import { lineRequirements } from '../../../lib/lineRequirements';
import { ramBrandNeedsConfirm } from '../../../lib/scanValidation';
import { lineRef, newOrdinals, productCount } from '../../../lib/productNo';

type Translate = (key: string, vars?: Record<string, string | number>) => string;

// The line model shared by the capture form (DesktopSubmit), the edit page
// (DesktopEditOrder) and the line drawer — kept apart from both pages so the
// drawer does not import back into the page that renders it.
export type Line = {
  category: Category;
  brand?: string;
  capacity?: string;
  generation?: string;
  type?: string;
  classification?: string;
  rank?: string;
  speed?: string;
  interface?: string;
  formFactor?: string;
  description?: string;
  itemType?: string;
  partNumber?: string;
  serialNumber?: string;
  chipNumber?: string;
  condition: string;
  qty: number | string;
  unitCost: number | string;
  sellPrice?: number | string;
  health?: number | null;
  rpm?: number | null;
  totalCost?: string;            // user-typed override (string-typed to allow blank)
  scanImageId?: string | null;
  scanConfidence?: number | null;
  scanImageUrl?: string | null;
  _confirmed?: boolean;
  // Set by a scan whose brand the AI couldn't name; cleared when the purchaser
  // confirms it against the photo. Lives on the line, not in drawer state, so
  // closing and reopening the drawer can't shake the question off.
  _brandNeedsConfirm?: boolean;
  // The part # disagreements "keep as entered" let stand (lib/ramPartQuestion).
  // On the line too, so Submit and Save don't ask what the drawer already did.
  _partKept?: string | null;
  _cid: string;                  // stable client id for React keys (never sent to the API)
  // DB id, once the line has been persisted. Null before that — which is why
  // photos are buffered rather than uploaded as they're picked.
  _dbId?: string | null;
  // A saved line edited since: the next write carries it as an update (the
  // edit page's Save, the new-PO page's Submit). Without it a saved line's
  // drawer edits stay on screen and never reach the PO.
  _dirty?: boolean;
  // The product's # on the PO — the server gives it when the line is saved and
  // never changes it, so it is read, never sent. Absent until then.
  no?: number | null;
  photos?: LinePhoto[];
};

export function blankLine(cat: Category): Line {
  return {
    _cid: crypto.randomUUID(),
    // One unit is the usual case and what the phone form opens with.
    category: cat, qty: 1, unitCost: '',
    condition: '',
    scanImageUrl: null,
  };
}

// `idxs` are the 0-based places of the lines in the list; lineRef names them.
export type DuplicatePartGroup = { partNumber: string; idxs: number[] };

// Two lines sharing a part number on the same PO is almost always a paste-error
// or a forgotten-already-added — surface it so the user can merge or confirm.
// Comparison is case-insensitive and trims whitespace; blanks are ignored. The
// returned `partNumber` carries the first-seen casing for display.
export function findDuplicatePartNumbers(
  lines: ReadonlyArray<{ partNumber?: string | null; no?: number | null }>,
): DuplicatePartGroup[] {
  const groups = new Map<string, DuplicatePartGroup>();
  lines.forEach((l, i) => {
    const raw = (l.partNumber ?? '').trim();
    if (!raw) return;
    const key = raw.toLowerCase();
    const g = groups.get(key);
    if (g) g.idxs.push(i);
    else groups.set(key, { partNumber: raw, idxs: [i] });
  });
  // A partial transfer's clone shares its source's part # and its #: one
  // product in two warehouses, not a duplicate.
  return [...groups.values()].filter(g => productCount(g.idxs.map(i => lines[i])) >= 2);
}

// Build a Line patch from an AI scan response — mirrors the mobile aiDefaults
// in SubmitForm.tsx so all flows share the same field-mapping. Returned as a
// Partial so callers can either spread it onto blankLine() (new line) or pass
// it through onChange() (live edit in the drawer).
// Low-confidence extractions are still prefilled (a rough draft beats an empty
// form); scanConfidence rides along so the drawer can flag it for review.
export function scanToLinePatch(scan: ScanResponse, category?: Category): Partial<Line> {
  const f = scan.extracted ?? {};
  return {
    scanImageId: scan.imageId ?? null,
    _brandNeedsConfirm: category === 'RAM' && ramBrandNeedsConfirm(f),
    scanConfidence: scan.confidence ?? null,
    scanImageUrl: scan.deliveryUrl ?? null,
    ...(f.brand        ? { brand: f.brand }               : {}),
    ...(f.capacity     ? { capacity: f.capacity }         : {}),
    ...(f.generation   ? { generation: f.generation }     : {}),
    ...(f.type         ? { type: f.type }                 : {}),
    ...(f.classification ? { classification: f.classification } : {}),
    ...(f.rank         ? { rank: f.rank }                 : {}),
    ...(f.speed        ? { speed: f.speed }               : {}),
    ...(f.interface    ? { interface: f.interface }       : {}),
    ...(f.formFactor   ? { formFactor: f.formFactor }     : {}),
    ...(f.description  ? { description: f.description }   : {}),
    ...(f.rpm          ? { rpm: Number(f.rpm) }           : {}),
    ...(f.partNumber   ? { partNumber: f.partNumber }     : {}),
  };
}

/**
 * Whether this line still owes a brand the purchaser has checked against the
 * scan photo. Every path that persists a line asks this — the drawer's confirm
 * button is only one of four. The category test matters: switching a scanned
 * RAM line to another category leaves the flag behind, and an SSD line must
 * not be asked a RAM question.
 *
 * The second test re-runs the same rule against the line's *own* brand, so
 * picking a real one in the Brand select answers the question as well as the
 * dialog does — being asked to re-pick what you just picked reads as a bug.
 * `Other` and off-catalog values still prompt: `Other` is the catalog's "I
 * don't know", which is precisely what the dialog is for. Note the flag itself
 * stays `true` on a line settled this way — only the dialog's confirm clears
 * it — but nothing else reads it and it never reaches the API.
 */
/** Whether a patch changes what the line says, not only its `_` bookkeeping. */
export const patchEditsLine = (patch: object): boolean =>
  Object.keys(patch).some(k => !k.startsWith('_'));

/**
 * A patch applied to a line, marking a saved line edited. Saved is read off
 * the line before the patch: the save's own patch sets `_confirmed` and the #.
 */
export const applyLinePatch = (l: Line, patch: Partial<Line>): Line =>
  l._confirmed && patchEditsLine(patch) ? { ...l, ...patch, _dirty: true } : { ...l, ...patch };

export const brandConfirmPending = (l: Line): boolean =>
  l.category === 'RAM'
  && !!l._brandNeedsConfirm
  && ramBrandNeedsConfirm({ brand: l.brand ?? '' });

/**
 * Index → the indexes of the other products sharing that line's part number,
 * leaving out a line with the same # (a transfer's clone of it).
 */
export function duplicatesByIndex(
  groups: readonly DuplicatePartGroup[],
  lines: ReadonlyArray<{ no?: number | null }>,
): Map<number, number[]> {
  const sameProduct = (i: number, j: number) => lines[i].no != null && lines[i].no === lines[j].no;
  const m = new Map<number, number[]>();
  for (const g of groups) {
    for (const i of g.idxs) m.set(i, g.idxs.filter(j => j !== i && !sameProduct(i, j)));
  }
  return m;
}

/** The id of the drawer's Qty input for the line at that list index. */
export const lineQtyInputId = (idx: number): string => `dw-qty-${idx}`;

/**
 * Puts the cursor in a line's Qty, its value selected, once the drawer the
 * caller just opened has rendered. A frame later because the drawer may be
 * mounting in the same click, and a dialog closing in it hands focus back to
 * its opener first.
 */
export function focusLineQty(idx: number): void {
  requestAnimationFrame(() => {
    const el = document.getElementById(lineQtyInputId(idx));
    if (el instanceof HTMLInputElement) { el.focus(); el.select(); }
  });
}

/**
 * One message per line that still holds up a save or a submit: the brand
 * check first, then the missing fields by name, then a generic nudge.
 */
export function lineBlockerMessages<L extends Line>(
  lines: readonly L[],
  t: Translate,
  lineReady: (l: L) => boolean,
  missingNamesFor: (l: L) => string | null,
): string[] {
  const newNos = newOrdinals(lines);
  return lines.flatMap((l, i) => {
    const line = lineRef(l, t, newNos[i]);
    if (brandConfirmPending(l)) {
      return [lines.length === 1 ? t('subConfirmBrandThis') : t('subConfirmBrandLine', { line })];
    }
    if (lineReady(l)) return [];
    const fields = missingNamesFor(l);
    if (fields) {
      return [lines.length === 1
        ? t('subMissingFieldsThis', { fields })
        : t('subMissingFieldsLine', { line, fields })];
    }
    return [lines.length === 1 ? t('subFillThisLine') : t('subFillLineN', { line })];
  });
}

/** Why a line can't be saved to the PO yet. */
export type SaveBlock = 'brand' | 'fields' | 'serials';

/**
 * The one rule for "can this line go onto the PO now", in the order Confirm
 * checks it: a brand the AI couldn't name, then required fields (qty and cost
 * included), then the serial rules the server also enforces (DDR5 needs
 * serials; a serial count must match qty). Confirm and the Scan RAM sheet
 * auto-save both ask this, so a scanned line saves exactly when a hand-entered
 * one would. Null = saveable.
 */
export function lineSaveBlock(l: Line): SaveBlock | null {
  if (brandConfirmPending(l)) return 'brand';
  if (!lineRequirements(l).ready) return 'fields';
  if (serialIssue(l)) return 'serials';
  return null;
}
