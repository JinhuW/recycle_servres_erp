import { describe, it, expect } from 'vitest';
import {
  lineRequirements, missingFieldNames, zeroCostLines, capacityGb, ssdBrandRequired, specFieldRequired,
  type RequirementLine,
} from './lineRequirements';

const SSD_OK = { category: 'SSD', brand: 'Intel', capacity: '960GB', interface: 'SATA', partNumber: 'SSDSC2KB960G8' };
const HDD_OK = { category: 'HDD', brand: 'Seagate', capacity: '8TB', interface: 'SAS', rpm: 7200, partNumber: 'ST8000NM0075' };

// Capture, the editor and the phone form all gate on this. A disagreement here
// is what let a line be blocked on one screen and saved on another.

const ram = (over: Partial<RequirementLine> = {}): RequirementLine => ({
  category: 'RAM',
  brand: 'Samsung', capacity: '32GB', generation: 'DDR4', type: 'RDIMM',
  classification: 'ECC', rank: '2Rx4', speed: '3200', partNumber: 'M393A4K40DB3-CWE',
  qty: 10, unitCost: 12.5,
  ...over,
});

describe('zero cost', () => {
  it('allowZeroCost takes a typed 0 and still names a blank', () => {
    expect(lineRequirements(ram({ unitCost: 0 })).missingKeys).toEqual(['unitCost']);
    expect(lineRequirements(ram({ unitCost: 0 }), { allowZeroCost: true }).ready).toBe(true);
    expect(lineRequirements(ram({ unitCost: null }), { allowZeroCost: true }).missingKeys).toEqual(['unitCost']);
    expect(lineRequirements(ram({ unitCost: '' }), { allowZeroCost: true }).missingKeys).toEqual(['unitCost']);
    expect(lineRequirements(ram({ unitCost: -1 }), { allowZeroCost: true }).missingKeys).toEqual(['unitCost']);
  });

  it('zeroCostLines finds units at $0, not a line counted down to none', () => {
    const free = { qty: 2, unitCost: 0 };
    expect(zeroCostLines([free, { qty: 1, unitCost: 5 }, { qty: 0, unitCost: 0 }])).toEqual([free]);
  });
});

describe('lineRequirements', () => {
  it('passes a fully filled RAM line', () => {
    expect(lineRequirements(ram())).toEqual({ ready: true, missingKeys: [] });
  });

  it('names a RAM spec field the editor used to let through', () => {
    expect(lineRequirements(ram({ speed: '' })).missingKeys).toEqual(['speedMhz']);
  });

  it('lists RAM gaps in form order, qty last', () => {
    expect(lineRequirements(ram({ brand: '', rank: '', qty: 0 })).missingKeys)
      .toEqual(['brand', 'rank', 'qty']);
  });

  it('still wants qty and unit cost from a DDR3 line that needs no label fields', () => {
    expect(lineRequirements({ category: 'RAM', generation: 'DDR3', capacity: '8GB', type: 'Server', qty: 0, unitCost: 0 }).missingKeys)
      .toEqual(['qty', 'unitCost']);
    expect(lineRequirements({ category: 'RAM', generation: 'DDR3', capacity: '8GB', type: 'Server', qty: 4, unitCost: 2 }).ready)
      .toBe(true);
  });

  it('asks Micron for its chip number and other brands not at all', () => {
    expect(lineRequirements(ram({ brand: 'Micron' })).missingKeys).toEqual(['chipNumber']);
    expect(lineRequirements(ram({ chipNumber: '' })).ready).toBe(true);
  });

  it('wants brand, capacity, interface, RPM and part # from an HDD', () => {
    expect(lineRequirements({ category: 'HDD', qty: 4, unitCost: 5 }).missingKeys)
      .toEqual(['brand', 'capacity', 'interfaceLbl', 'rpm', 'partNumber']);
    expect(lineRequirements({ ...HDD_OK, qty: 4, unitCost: 5 }).ready).toBe(true);
  });

  it('wants capacity, interface and part # from an SSD', () => {
    expect(lineRequirements({ category: 'SSD', qty: 4, unitCost: 5 }).missingKeys)
      .toEqual(['capacity', 'interfaceLbl', 'partNumber']);
    expect(lineRequirements({ ...SSD_OK, qty: 4, unitCost: 5 }).ready).toBe(true);
  });

  // A Mixed lot has no label part number; Submit offers one made of its specs.
  it('leaves the part # to the specs on a Mixed-brand SSD', () => {
    const mixed = { category: 'SSD', brand: 'Mixed', capacity: '480GB', interface: 'SATA', qty: 4, unitCost: 5 };
    expect(lineRequirements(mixed).ready).toBe(true);
    expect(specFieldRequired(mixed, 'partNumber')).toBe(false);
  });

  // Small SSDs move as anonymous bulk lots; above 800GB the brand is part of
  // the line's identity and the form blocks until it's filled.
  it('asks an SSD for its brand only above 800GB', () => {
    const drive = { category: 'SSD', interface: 'SATA', partNumber: 'X', qty: 4, unitCost: 5 };
    expect(lineRequirements({ ...drive, capacity: '1.92TB' }).missingKeys).toEqual(['brand']);
    expect(lineRequirements({ ...drive, capacity: '960GB' }).missingKeys).toEqual(['brand']);
    expect(lineRequirements({ ...drive, capacity: '800GB' }).ready).toBe(true);
    expect(lineRequirements({ ...drive, capacity: '480GB' }).ready).toBe(true);
    expect(lineRequirements({ ...drive, capacity: '960GB', brand: 'Intel' }).ready).toBe(true);
  });

  // The star on a field is the rule's own answer, field by field.
  it('stars exactly what it asks for', () => {
    for (const [line, keys] of [
      [{ category: 'SSD', capacity: '1.92TB' }, ['brand', 'capacity', 'interfaceLbl', 'partNumber']],
      [{ category: 'SSD', capacity: '480GB' }, ['capacity', 'interfaceLbl', 'partNumber']],
      [{ category: 'HDD' }, ['brand', 'capacity', 'interfaceLbl', 'rpm', 'partNumber']],
      [{ category: 'Other' }, ['lfItemType', 'lfPartSku']],
    ] as const) {
      const all = ['brand', 'capacity', 'interfaceLbl', 'formFactor', 'rpm', 'partNumber', 'lfItemType', 'lfPartSku', 'condition'];
      expect(all.filter(k => specFieldRequired(line, k))).toEqual(keys);
      // Everything starred and blank is named; the capacity typed is not.
      expect(lineRequirements({ ...line, qty: 1, unitCost: 1 }).missingKeys)
        .toEqual(keys.filter(k => !('capacity' in line && k === 'capacity')));
    }
  });

  // A saved line nobody opened predates the rule and isn't being written.
  it('skips the identity fields only when asked', () => {
    expect(lineRequirements({ category: 'SSD', qty: 4, unitCost: 5 }, { requireSpecs: false }).ready).toBe(true);
  });

  it('wants a type and a part number from an Other line', () => {
    expect(lineRequirements({ category: 'Other', qty: 1, unitCost: 5 }).missingKeys)
      .toEqual(['lfItemType', 'lfPartSku']);
    expect(lineRequirements({ category: 'Other', itemType: 'Cable', partNumber: 'SFF-8087', qty: 1, unitCost: 5 }).ready)
      .toBe(true);
  });

  it('lets an Other line through without a description', () => {
    const line: RequirementLine = { category: 'Other', itemType: 'CPU', partNumber: 'i5-7500', qty: 21, unitCost: 5 };
    expect(lineRequirements({ ...line, description: '' }).ready).toBe(true);
    expect(lineRequirements({ ...line, description: null }).ready).toBe(true);
  });

  // Blanks arrive as '' from the desktop form and null from the API, and a
  // field holding nothing but spaces is blank however it got there.
  it('treats whitespace, null and undefined alike', () => {
    expect(lineRequirements({ ...SSD_OK, capacity: '1.92TB', brand: '   ', qty: 1, unitCost: 5 }).missingKeys).toEqual(['brand']);
    expect(lineRequirements({ ...SSD_OK, capacity: '1.92TB', brand: null, qty: 1, unitCost: 5 }).missingKeys).toEqual(['brand']);
    expect(lineRequirements({ category: 'Other', itemType: ' ', partNumber: ' ', qty: 1, unitCost: 5 }).missingKeys)
      .toEqual(['lfItemType', 'lfPartSku']);
  });

  // The forms hold qty as a string while it is being typed, and an emptied
  // field is neither 0 nor a number.
  it('reads a typed qty, and rejects blank or zero', () => {
    expect(lineRequirements({ ...SSD_OK, qty: '12', unitCost: 5 }).ready).toBe(true);
    expect(lineRequirements({ ...SSD_OK, qty: '', unitCost: 5 }).missingKeys).toEqual(['qty']);
    expect(lineRequirements({ ...SSD_OK, qty: 0, unitCost: 5 }).missingKeys).toEqual(['qty']);
  });

  // A line already on a PO may be counted down to 0 when none of it arrived;
  // blank is still blank, and a new line still needs one.
  it('takes 0 for an existing line only when asked, never blank', () => {
    const ssd = { ...SSD_OK, unitCost: 5 };
    expect(lineRequirements({ ...ssd, qty: 0 }, { allowZeroQty: true }).ready).toBe(true);
    expect(lineRequirements({ ...ssd, qty: '0' }, { allowZeroQty: true }).ready).toBe(true);
    expect(lineRequirements({ ...ssd, qty: '' }, { allowZeroQty: true }).missingKeys).toEqual(['qty']);
    expect(lineRequirements({ ...ssd, qty: null }, { allowZeroQty: true }).missingKeys).toEqual(['qty']);
    expect(lineRequirements({ ...ssd, qty: -1 }, { allowZeroQty: true }).missingKeys).toEqual(['qty']);
    expect(lineRequirements({ ...ssd, qty: 0 }).missingKeys).toEqual(['qty']);
  });

  // One name per field, everywhere: "Qty" on capture and "Quantity" in the
  // editor were the same blank field described two ways.
  it('names the missing quantity with the label the drawer prints', () => {
    expect(lineRequirements({ ...SSD_OK, qty: 0, unitCost: 5 }).missingKeys)
      .toEqual(['qty']);
  });

  // The drawers hold the cost as a string while it is typed; the phone form
  // and the API hand over a number, and a blank arrives as '' or 0.
  it('wants a unit cost above zero, however the form spells it', () => {
    const ssd = { ...SSD_OK, qty: 4 };
    expect(lineRequirements({ ...ssd, unitCost: '12.5' }).ready).toBe(true);
    expect(lineRequirements({ ...ssd, unitCost: 3 }).ready).toBe(true);
    expect(lineRequirements({ ...ssd }).missingKeys).toEqual(['unitCost']);
    expect(lineRequirements({ ...ssd, unitCost: '' }).missingKeys).toEqual(['unitCost']);
    expect(lineRequirements({ ...ssd, unitCost: null }).missingKeys).toEqual(['unitCost']);
    expect(lineRequirements({ ...ssd, unitCost: 0 }).missingKeys).toEqual(['unitCost']);
    expect(lineRequirements({ ...ssd, unitCost: '0' }).missingKeys).toEqual(['unitCost']);
    expect(lineRequirements({ ...ssd, unitCost: -1 }).missingKeys).toEqual(['unitCost']);
  });

  it('lists the cost after the quantity, in form order', () => {
    expect(lineRequirements({ ...HDD_OK, brand: '', qty: 0, unitCost: 0 }).missingKeys)
      .toEqual(['brand', 'qty', 'unitCost']);
  });

  // The editor holds hundreds of legacy $0 lines; one the user never touched
  // is not being re-submitted, so the page can ask the rule to skip the cost.
  it('skips the cost only when asked', () => {
    const free = { ...HDD_OK, qty: 4, unitCost: 0 };
    expect(lineRequirements(free, { requireCost: false }).ready).toBe(true);
    expect(lineRequirements(free, { requireCost: true }).missingKeys).toEqual(['unitCost']);
    expect(lineRequirements(free, {}).missingKeys).toEqual(['unitCost']);
  });
});

describe('capacityGb / ssdBrandRequired', () => {
  it('reads the catalog capacity spellings', () => {
    expect(capacityGb('240GB')).toBe(240);
    expect(capacityGb('1.92TB')).toBe(1920);
    expect(capacityGb('7.68tb')).toBe(7680);
    expect(capacityGb(' 960 GB ')).toBe(960);
  });

  it('is null for blank or free-typed junk, which then requires no brand', () => {
    expect(capacityGb('')).toBeNull();
    expect(capacityGb(null)).toBeNull();
    expect(capacityGb('a lot')).toBeNull();
    expect(ssdBrandRequired('a lot')).toBe(false);
    expect(ssdBrandRequired(null)).toBe(false);
  });

  it('flips exactly above 800GB', () => {
    expect(ssdBrandRequired('800GB')).toBe(false);
    expect(ssdBrandRequired('801GB')).toBe(true);
    expect(ssdBrandRequired('0.8TB')).toBe(false);
    expect(ssdBrandRequired('1TB')).toBe(true);
  });
});

describe('missingFieldNames', () => {
  const t = (k: string) => ({ brand: 'Brand', speedMhz: 'Speed (MHz)' } as Record<string, string>)[k] ?? k;

  it('joins with a comma in English and an ideographic comma in Chinese', () => {
    expect(missingFieldNames(['brand', 'speedMhz'], t, 'en')).toBe('Brand, Speed (MHz)');
    expect(missingFieldNames(['brand', 'speedMhz'], t, 'zh')).toBe('Brand、Speed (MHz)');
  });

  it('is null when nothing is missing, so callers can fall back to a generic prompt', () => {
    expect(missingFieldNames([], t, 'en')).toBeNull();
  });
});
