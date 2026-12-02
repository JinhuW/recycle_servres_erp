// Filters for the public buyer catalog. Buyers shop by spec, so each category
// gets the fields its buyers ask for, every value carries a live count, and a
// value no product has never shows. Within one field the picks are OR'd
// (DDR4 or DDR5); across fields they narrow (DDR4 and 32GB).
import type { CatalogProduct } from './shop';

export type FacetField =
  | 'brand' | 'generation' | 'capacity' | 'speed' | 'classification' | 'rank'
  | 'interface' | 'form_factor' | 'type' | 'condition';

export type Selection = Partial<Record<FacetField, string[]>>;

export type FacetValue = { value: string; count: number };
export type Facet = { field: FacetField; values: FacetValue[] };

const BY_CATEGORY: Record<string, FacetField[]> = {
  RAM: ['generation', 'capacity', 'speed', 'classification', 'rank', 'type', 'brand', 'condition'],
  SSD: ['capacity', 'interface', 'form_factor', 'brand', 'condition'],
  HDD: ['capacity', 'interface', 'form_factor', 'brand', 'condition'],
};
const DEFAULT_FIELDS: FacetField[] = ['brand', 'condition'];

/** The fields worth filtering on: a category's own, or the common two. */
export function facetFields(category: string | null): FacetField[] {
  return (category && BY_CATEGORY[category]) || DEFAULT_FIELDS;
}

function valuesOf(p: CatalogProduct, field: FacetField): string[] {
  if (field === 'condition') return p.conditions;
  const v = p[field];
  return typeof v === 'string' && v.trim() ? [v.trim()] : [];
}

function matchesField(p: CatalogProduct, field: FacetField, picked: string[] | undefined): boolean {
  if (!picked || picked.length === 0) return true;
  const have = valuesOf(p, field);
  return picked.some((v) => have.includes(v));
}

export function matchesSelection(p: CatalogProduct, sel: Selection, except?: FacetField): boolean {
  for (const f of Object.keys(sel) as FacetField[]) {
    if (f !== except && !matchesField(p, f, sel[f])) return false;
  }
  return true;
}

// "32GB" before "128GB", "2933" before "3200", "1.92TB" after "960GB".
function magnitude(v: string): number | null {
  const m = /^(\d+(?:\.\d+)?)\s*(tb|gb|mb)?/i.exec(v.trim());
  if (!m) return null;
  const n = Number(m[1]);
  const unit = (m[2] ?? '').toLowerCase();
  return unit === 'tb' ? n * 1024 : unit === 'mb' ? n / 1024 : n;
}

function compareValues(a: string, b: string): number {
  const ma = magnitude(a);
  const mb = magnitude(b);
  if (ma !== null && mb !== null && ma !== mb) return ma - mb;
  if (ma !== null && mb === null) return -1;
  if (ma === null && mb !== null) return 1;
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

/**
 * Each field's values with how many products would match if the buyer picked
 * it, given everything else they picked. A field's own picks don't narrow its
 * counts, so ticking DDR4 still shows how many DDR5 there are. A picked value
 * stays listed even at 0, so it can always be unticked.
 */
export function buildFacets(products: CatalogProduct[], fields: FacetField[], sel: Selection): Facet[] {
  return fields.map((field) => {
    const counts = new Map<string, number>();
    for (const p of products) {
      if (!matchesSelection(p, sel, field)) continue;
      for (const v of new Set(valuesOf(p, field))) counts.set(v, (counts.get(v) ?? 0) + 1);
    }
    for (const v of sel[field] ?? []) if (!counts.has(v)) counts.set(v, 0);
    const values = [...counts.entries()]
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => compareValues(a.value, b.value));
    return { field, values };
  }).filter((f) => f.values.length > 1 || (sel[f.field]?.length ?? 0) > 0);
}

export function toggle(sel: Selection, field: FacetField, value: string): Selection {
  const cur = sel[field] ?? [];
  const next = cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value];
  const out = { ...sel };
  if (next.length) out[field] = next; else delete out[field];
  return out;
}

/** Keeps only the picks a category's filters still offer. */
export function pruneSelection(sel: Selection, fields: FacetField[]): Selection {
  const out: Selection = {};
  for (const f of fields) if (sel[f]?.length) out[f] = sel[f];
  return out;
}

export function selectionCount(sel: Selection): number {
  return Object.values(sel).reduce((n, v) => n + (v?.length ?? 0), 0);
}
