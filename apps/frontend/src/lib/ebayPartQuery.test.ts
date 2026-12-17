import { describe, expect, it } from 'vitest';
import { ebayPartQuery, ebayTitleIsMultiUnit, ebayTitleMatches, isPlaceholderPartNumber } from '@recycle-erp/shared';

// The values are taken from the Market list as it stood.
describe('ebayPartQuery', () => {
  it.each([
    ['', 'empty'],
    ['   ', 'empty'],
    [null, 'empty'],
  ])('passes over a blank part number %j', (pn, reason) => {
    expect(ebayPartQuery(pn)).toEqual({ ok: false, reason });
  });

  it.each([
    'n/a', 'Na', 'NC', 'None', 'Other', 'UNKNOWN', 'Mixed', // placeholders
    '1', '7', '30402', '7515499', 'AFR', 'BB1', 'EB0', 'Msi', 'SHIELD',          // too short or no digit
    'MIXED_512GB_SATA_2.5', 'Mixed 256gb 2230',               // synthesised mixed lots
    'SMOKETEST-DUP-01', 'R740_XD_BROKEN',                     // notes in the field
    '6521AA5514L... (型号待核实)', 'JROC403600172408G-BM×2',
    '0TWPW0 & 699-5G410-0501-210/230',
    'SATA 240G',
    'Samsung SSD 850 EVO 2TB', 'Nvidia Quadro RTX 5000 GPU',  // descriptions
  ])('passes over the note-like %j', (pn) => {
    expect(ebayPartQuery(pn)).toEqual({ ok: false, reason: 'note' });
  });

  it.each([
    ['M393A4K40CB2-CTD', ['M393A4K40CB2-CTD']],
    ['i5-10500', ['i5-10500']],
    ['MZ7LM960HCHP-00003', ['MZ7LM960HCHP-00003']],
    ['XEON GOLD 6226R', ['XEON GOLD 6226R']],
    ['936835-001', ['936835-001']],
    ['420-00084-01', ['420-00084-01']],
    // A trailing die revision also asks without it.
    ['HMA81GU6CJR8N-XN N0 AD', ['HMA81GU6CJR8N-XN N0 AD', 'HMA81GU6CJR8N-XN']],
  ])('searches for %j', (pn, queries) => {
    expect(ebayPartQuery(pn)).toEqual({ ok: true, queries });
  });
});

describe('ebayTitleMatches', () => {
  it('matches across separators and case', () => {
    expect(ebayTitleMatches('Samsung 64GB 2Rx4 PC4-2666V M393A8G40MB2CTD server RAM', 'M393A8G40MB2-CTD')).toBe(true);
    expect(ebayTitleMatches('Intel Core i5 10500 3.1GHz CPU', 'i5-10500')).toBe(true);
  });

  it('refuses a title that names another part', () => {
    expect(ebayTitleMatches('Intel Core i5-10500T CPU', 'i5-10505')).toBe(false);
  });

  // A model number ending in digits is another product with a suffix or a
  // revision word after it.
  it.each([
    ['Intel Core i7-9700K 3.6GHz', 'i7-9700'],
    ['Intel Core i5-10500T CPU', 'i5-10500'],
    ['Intel Xeon Gold 6130T 2.10GHz', 'XEON GOLD 6130'],
    ['AMD EPYC 7302P 16-Core', 'EPYC 7302'],
    ['Intel Xeon Gold 6248R', 'Gold 6248'],
    ['Intel Xeon E5-2680 v4 2.4GHz', 'E5-2680'],
    ['Intel Xeon E5-2680V4', 'E5-2680'],
    ['NVIDIA GeForce RTX 3090 Ti 24GB', 'RTX 3090'],
    ['NVIDIA GeForce RTX 4070 SUPER 12GB', 'RTX 4070'],
    ['AMD Radeon RX 6800 XT 16GB', 'RX 6800'],
    ['Intel Core i9-10900X', 'i9-10900'],
  ])('refuses %j for %j', (title, query) => {
    expect(ebayTitleMatches(title, query)).toBe(false);
  });

  it.each([
    ['Intel Core i5 10500 3.1GHz CPU', 'i5-10500'],
    ['Intel Core i5-10500 3.1GHz', 'i5-10500'],
    ['Intel Core i7-9700 3.0GHz LGA1151 Desktop Processor', 'i7-9700'],
    ['Intel Xeon Gold 6130 2.1GHz SR3B9', 'XEON GOLD 6130'],
    ['Intel Xeon E5-2680 0 2.7GHz SR0KH', 'E5-2680'],
    ['NVIDIA GeForce RTX 3090 Founders Edition 24GB', 'RTX 3090'],
    ['NVIDIA RTX3090 24GB', 'RTX 3090'],
    ['HPE 936835-001 32GB 2Rx4 PC4-2666V', '936835-001'],
    ['Samsung PM883 3.84TB SATA 6Gb/s SSD', 'PM883'],
    // A vendor part number still matches with a suffix the listing adds.
    ['Samsung 16GB M393A2K40BB1-CRC0Q', 'M393A2K40BB1-CRC'],
    ['Micron 32GB MTA36ASF4G72PZ-2G9E2', 'MTA36ASF4G72PZ-2G9'],
  ])('accepts %j for %j', (title, query) => {
    expect(ebayTitleMatches(title, query)).toBe(true);
  });

  it.each([
    ['Dell OptiPlex 7070 SFF Intel i7-9700 3.0GHz 16GB 512GB SSD Win 11 Pro', 'i7-9700'],
    ['HP Z4 G4 Workstation Xeon W-2135 3.7GHz 32GB 1TB', 'W-2135'],
    ['Dell PowerEdge R640 1U Xeon Gold 6130 64GB H730P', 'XEON GOLD 6130'],
    ['Lenovo ThinkCentre M720q Tiny i5-9500T', 'i5-9500'],
  ])('refuses the whole machine %j for %j', (title, query) => {
    expect(ebayTitleMatches(title, query)).toBe(false);
  });

  // A spare or vendor part number ending in digits is not a model number: the
  // machine it fits and a suffix the listing adds don't make it another part.
  it.each([
    ['HPE ProLiant DL380 Gen10 850880-001 800W PSU', '850880-001'],
    ['HPE 850880-001B Power Supply', '850880-001'],
    ['Samsung PM863a 960GB MZ7LM960HCHP-00003 for Dell PowerEdge', 'MZ7LM960HCHP-00003'],
    ['Lenovo ThinkSystem 05-25699-00 HBA', '05-25699-00'],
    ['HP EliteBook 840 G7 L62758-601 Motherboard', 'L62758-601'],
    ['HPE ProLiant 937236-855 1.2TB SAS', '937236-855'],
  ])('accepts the part %j for %j', (title, query) => {
    expect(ebayTitleMatches(title, query)).toBe(true);
  });
});

describe('ebayTitleIsMultiUnit', () => {
  it.each([
    'NVIDIA Tesla T4 16GB PCIe x16 GPU',
    'NVIDIA Tesla T4 16GB PCIe 3.0 x16',
    'Samsung PM983 3.84TB NVMe PCIe 3.0 x4 U.2',
    'LSI 9300-8i 12Gb/s SAS HBA PCIe x8 IT mode',
    'Mellanox ConnectX-5 PCI Express x16 100GbE',
    'Intel X710-DA2 10GbE Dual Port SFP+',
    'Intel X520-DA2 2x 10GbE SFP+',
    'AMD Ryzen 9 5950X',
    'AMD Threadripper 3970X',
    'Intel Core i9-10900X',
    'Seagate Exos X18 16TB ST16000NM000J',
    'Seagate Exos X18',
    'Samsung PM1733 3.84TB NVMe PCIe Gen4 x4',
    'Mellanox ConnectX-4 2x 25GbE SFP28',
    'Intel i350-T4 4x 1GbE',
    'Samsung 16GB (1x16GB) DDR4',
    'Samsung 16GB 2Rx4 PC4-2666V',
    'LSI 9300-8i HBA x8 IT mode',
  ])('a single unit: %j', (title) => {
    expect(ebayTitleIsMultiUnit(title)).toBe(false);
  });

  it.each([
    'Lot of 4 Samsung 16GB',
    '4x Samsung 16GB PC4',
    'Samsung 16GB x4',
    'Samsung 16GB x4 DDR4 RDIMM',
    'Samsung 64GB (4 x 16GB) kit',
    'Samsung 64GB (4x16GB)',
    'Samsung 16GB (4)',
    'Kingston 2x8GB DDR4',
    'Dell PowerEdge R740 2x Xeon Gold 6130 128GB',
    'Samsung 16GB DDR4 x 2 RDIMM',
    'Samsung 16GB DDR4 x2 RDIMM',
    'Samsung 16GB DDR4 RDIMM (x4)',
    'Intel Xeon Gold 6130 x 2',
  ])('several units: %j', (title) => {
    expect(ebayTitleIsMultiUnit(title)).toBe(true);
  });
});

describe('isPlaceholderPartNumber', () => {
  it.each(['mixed', ' MIXED ', 'N/A', 'n/a', 'No-PN', 'unknown', '?'])('%j is a placeholder', (pn) => {
    expect(isPlaceholderPartNumber(pn)).toBe(true);
  });

  it.each(['', null, 'M393A2K40BB1-CRC', 'MIXED_512GB_SATA', 'NA-1'])('%j is not', (pn) => {
    expect(isPlaceholderPartNumber(pn)).toBe(false);
  });
});
