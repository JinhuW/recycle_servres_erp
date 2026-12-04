import { describe, expect, it } from 'vitest';
import { ebayPartQuery, ebayTitleMatches } from '@recycle-erp/shared';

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
});
