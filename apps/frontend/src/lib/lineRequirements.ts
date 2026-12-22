import { synthesizePartNumber } from '@recycle-erp/shared';
import { missingRamFields, type RamRequiredLine } from './ramRequired';

// What a purchase-order line still needs before it can be saved — one rule for
// every screen that asks the question. Capture, the editor and the phone form
// each grew their own copy, so the same blank field was named "Qty" on one and
// "Quantity" on another, and a RAM line missing its speed was blocked at
// capture yet saveable in the editor. The keys returned here are the i18n keys
// of the labels the forms print, so a message can never name a field by a word
// that isn't on screen.

export type RequirementLine = RamRequiredLine & {
  category: string;
  interface?: string | null;
  formFactor?: string | null;
  rpm?: number | string | null;
  description?: string | null;
  itemType?: string | null;
  qty?: number | string | null;
  unitCost?: number | string | null;
};

// Small SSDs move as anonymous bulk lots, so brand isn't worth blocking on.
// Above this size a drive is an enterprise part whose value depends on who
// made it, so the brand becomes part of the line's identity.
export const SSD_BRAND_REQUIRED_OVER_GB = 800;

/** Catalog capacity string ("960GB", "1.92TB") as gigabytes, or null. */
export function capacityGb(capacity?: string | null): number | null {
  const m = /^\s*(\d+(?:\.\d+)?)\s*(GB|TB)\s*$/i.exec(capacity ?? '');
  if (!m) return null;
  return Number(m[1]) * (m[2].toUpperCase() === 'TB' ? 1000 : 1);
}

/** Whether an SSD line's capacity puts it over the brand-required threshold. */
export function ssdBrandRequired(capacity?: string | null): boolean {
  const gb = capacityGb(capacity);
  return gb != null && gb > SSD_BRAND_REQUIRED_OVER_GB;
}

// The identity fields of the drive and Other categories, label key → line
// field, in form order. RAM has its own table (ramRequired.ts).
//
// An `Other` line is identified by its type and its part number. The
// description is prose — helpful, but two people write it two ways, so it
// can't be what the line is looked up by.
const SPEC_FIELDS: Readonly<Record<string, readonly (readonly [string, keyof RequirementLine])[]>> = {
  SSD: [['brand', 'brand'], ['capacity', 'capacity'], ['interfaceLbl', 'interface'], ['partNumber', 'partNumber']],
  HDD: [['brand', 'brand'], ['capacity', 'capacity'], ['interfaceLbl', 'interface'], ['rpm', 'rpm'], ['partNumber', 'partNumber']],
  Other: [['lfItemType', 'itemType'], ['lfPartSku', 'partNumber']],
};

/**
 * Whether a drive or Other field, by its label key, must be filled on this
 * line — the one answer the forms' `*` and the save's blockers share, so a
 * starred field is one the save asks for and an unstarred one never is.
 * Every submit already refused a line with no part number; asking here names
 * it while the line is still open. A part number the specs can make (a
 * Mixed-brand SSD) is offered at submit instead.
 */
export function specFieldRequired(line: RequirementLine, labelKey: string): boolean {
  if (!SPEC_FIELDS[line.category]?.some(([k]) => k === labelKey)) return false;
  if (line.category === 'SSD') {
    if (labelKey === 'brand') return ssdBrandRequired(line.capacity);
    if (labelKey === 'partNumber') return synthesizePartNumber('SSD', line) === null;
  }
  return true;
}

/** Label keys of the identity fields still blank, in form order. */
function missingIdentityFields(line: RequirementLine): string[] {
  if (line.category === 'RAM') return missingRamFields(line);
  return (SPEC_FIELDS[line.category] ?? [])
    .filter(([key, field]) => specFieldRequired(line, key) && !String(line[field] ?? '').trim())
    .map(([key]) => key);
}

/**
 * The required fields still blank, in form order, and whether the line is
 * complete. A unit cost above zero is part of that: a blank one reads as 0,
 * and a $0 line used to sail through every form only to have the whole order
 * refused at hand-off. `requireCost: false` is for the editor's untouched
 * legacy lines — hundreds sit at $0 in production, and a line the user never
 * opened is not being re-submitted.
 *
 * `allowZeroQty` is for a line already on a PO: it may be counted down to 0
 * when none of it arrived, which keeps the PO's line numbers where deleting it
 * would not. A blank qty is still missing. A new line needs at least 1.
 *
 * `requireSpecs: false` is the same allowance for the identity fields: a
 * saved line nobody touched predates today's rule, and the save doesn't
 * write it.
 *
 * `allowZeroCost` is the phone form's: a typed 0 is an answer, and the purchaser
 * is asked about it when the PO leaves Draft. A blank cost is still missing.
 */
export function lineRequirements(
  line: RequirementLine,
  { requireCost = true, requireSpecs = true, allowZeroQty = false, allowZeroCost = false }: {
    requireCost?: boolean; requireSpecs?: boolean; allowZeroQty?: boolean; allowZeroCost?: boolean;
  } = {},
): {
  ready: boolean;
  missingKeys: string[];
} {
  const missingKeys = requireSpecs ? missingIdentityFields(line) : [];
  const qtyOk = allowZeroQty
    ? line.qty !== '' && line.qty != null && Number.isInteger(Number(line.qty)) && Number(line.qty) >= 0
    : Number(line.qty) > 0;
  if (!qtyOk) missingKeys.push('qty');
  const costOk = allowZeroCost
    ? line.unitCost !== '' && line.unitCost != null && Number(line.unitCost) >= 0
    : Number(line.unitCost) > 0;
  if (requireCost && !costOk) missingKeys.push('unitCost');
  return { ready: missingKeys.length === 0, missingKeys };
}

/** The lines a purchaser is asked about before a PO leaves Draft. A line counted
 *  down to no units costs nothing either way, so it isn't one of them. */
export function zeroCostLines<T extends { qty?: number | string | null; unitCost?: number | string | null }>(
  lines: readonly T[],
): T[] {
  return lines.filter(l => Number(l.qty) > 0 && !(Number(l.unitCost) > 0));
}

/**
 * "Brand, Speed (MHz), …" for a message, or null when nothing is missing.
 * Chinese lists with an ideographic comma, which is what a reader expects and
 * what every other enumeration in the app uses.
 */
export function missingFieldNames(
  keys: readonly string[],
  t: (key: string) => string,
  lang: string,
): string | null {
  return keys.length ? keys.map(t).join(lang === 'zh' ? '、' : ', ') : null;
}
