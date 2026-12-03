import { describe, it, expect } from 'vitest';
import { buildFacets, facetFields, matchesSelection, pruneSelection, selectionCount, toggle } from './shopFacets';
import type { CatalogProduct } from './shop';

const ram = (key: string, generation: string, capacity: string, speed: string, conditions = ['Used']): CatalogProduct => ({
  key, category: 'RAM', brand: 'Samsung', capacity, generation, type: 'Server', classification: 'RDIMM',
  rank: '2Rx4', speed, interface: null, form_factor: null, description: null, part_number: key,
  conditions, qty: 4, image: null,
});

const products = [
  ram('a', 'DDR4', '32GB', '2933'),
  ram('b', 'DDR4', '128GB', '3200'),
  ram('c', 'DDR5', '32GB', '4800', ['New', 'Used']),
  ram('d', 'DDR4', '16GB', '2400'),
];

describe('facetFields', () => {
  it('asks RAM buyers for RAM specs and everyone else for brand and condition', () => {
    expect(facetFields('RAM')).toContain('generation');
    expect(facetFields('SSD')).toContain('interface');
    expect(facetFields('CPU')).toEqual(['brand', 'condition']);
    expect(facetFields(null)).toEqual(['brand', 'condition']);
  });
});

describe('buildFacets', () => {
  it('counts each value and sorts sizes by magnitude', () => {
    const [cap] = buildFacets(products, ['capacity'], {});
    expect(cap.values).toEqual([
      { value: '16GB', count: 1 }, { value: '32GB', count: 2 }, { value: '128GB', count: 1 },
    ]);
  });

  it('leaves a field its own picks to count, and narrows the others', () => {
    const sel = { generation: ['DDR4'] };
    const facets = buildFacets(products, ['generation', 'capacity'], sel);
    const gen = facets.find((f) => f.field === 'generation')!;
    expect(gen.values).toEqual([{ value: 'DDR4', count: 3 }, { value: 'DDR5', count: 1 }]);
    const cap = facets.find((f) => f.field === 'capacity')!;
    expect(cap.values.map((v) => v.value)).toEqual(['16GB', '32GB', '128GB']);
    expect(cap.values.find((v) => v.value === '32GB')!.count).toBe(1);
  });

  it('hides a field with only one value, unless something in it is picked', () => {
    expect(buildFacets(products, ['brand'], {})).toEqual([]);
    expect(buildFacets(products, ['brand'], { brand: ['Samsung'] })).toHaveLength(1);
  });

  it('keeps a picked value listed at 0 so it can be unticked', () => {
    const [cap] = buildFacets(products, ['capacity'], { capacity: ['64GB'] });
    expect(cap.values).toContainEqual({ value: '64GB', count: 0 });
  });

  it('counts a product once per condition it comes in', () => {
    const [cond] = buildFacets(products, ['condition'], {});
    expect(cond.values).toEqual([{ value: 'New', count: 1 }, { value: 'Used', count: 4 }]);
  });
});

describe('selection', () => {
  it('ORs within a field and ANDs across fields', () => {
    const sel = { generation: ['DDR4', 'DDR5'], capacity: ['32GB'] };
    expect(products.filter((p) => matchesSelection(p, sel)).map((p) => p.key)).toEqual(['a', 'c']);
  });

  it('toggles values on and off and drops an emptied field', () => {
    let sel = toggle({}, 'capacity', '32GB');
    sel = toggle(sel, 'capacity', '16GB');
    expect(selectionCount(sel)).toBe(2);
    sel = toggle(toggle(sel, 'capacity', '32GB'), 'capacity', '16GB');
    expect(sel).toEqual({});
  });

  it('keeps only the picks a category still offers', () => {
    expect(pruneSelection({ generation: ['DDR4'], brand: ['Intel'] }, facetFields('CPU'))).toEqual({ brand: ['Intel'] });
  });
});
