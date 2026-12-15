import { ddr5SpecKey, isPlaceholderPartNumber, ramFamily, ramFamilyLabel } from '@recycle-erp/shared';
import type { Ddr5SpecRow } from '@recycle-erp/shared';

// How inventory lines fold into products: shared by the grouped Inventory view
// and the public buyer catalog, so a buyer's product is the desk's product.

export type GroupKeyRow = Ddr5SpecRow & { id: unknown; category: unknown; part_number: unknown; canon: unknown };

// DDR5 groups by spec — buyers take any stick of the same brand, type,
// capacity, rank, speed and form — so its part number never splits a product
// and a lot without one still joins. Other RAM groups by module family, so
// packaging suffixes (-CTD, -CTD7Q, -CTDQ) stop splitting one stick into
// several products; everything else, and RAM no scheme reads, by canonical
// part number. A placeholder part number (`mixed`, `N/A`) names no product:
// such a lot is its own, as if it had none, or every "mixed" lot — laptop
// SODIMMs and server RDIMMs alike — would be one product.
export function productGroupKey(r: GroupKeyRow): string {
  const spec = ddr5SpecKey(r);
  if (spec) return spec;
  if (typeof r.part_number === 'string' && isPlaceholderPartNumber(r.part_number)) return `line:${r.id}`;
  if (r.category === 'RAM' && typeof r.part_number === 'string') {
    const fam = ramFamily(r.part_number);
    if (fam) return fam.key;
  }
  return typeof r.canon === 'string' && r.canon.length > 0 ? r.canon : `line:${r.id}`;
}

const isSpecGroup = (key: string): boolean => key.startsWith('ddr5:');

export function groupPartNumbers(lots: GroupKeyRow[]): string[] {
  const seen = new Map<string, string>();
  for (const l of lots) {
    if (typeof l.part_number !== 'string' || typeof l.canon !== 'string' || !l.canon) continue;
    if (!seen.has(l.canon)) seen.set(l.canon, l.part_number);
  }
  return [...seen.values()];
}

/**
 * One part number as written, or the family's `M393A2K43BB1-CTD*` when lots
 * differ. A spec group's members share no family, so differing part numbers
 * give it none: the row shows its count and the lots table names each one.
 */
export function groupPartLabel(key: string, repPn: string, lots: GroupKeyRow[]): string | null {
  const pns = groupPartNumbers(lots);
  if (pns.length < 2) return repPn;
  if (isSpecGroup(key)) return null;
  const fam = ramFamily(repPn);
  return fam ? ramFamilyLabel(repPn, fam) : repPn;
}
