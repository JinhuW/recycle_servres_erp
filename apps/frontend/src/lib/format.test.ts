import { describe, it, expect } from 'vitest';
import { fmtMoney, fmtOrderTotal0, fmtSigned, fmtUSD, fmtUSD0 } from './format';

describe('fmtOrderTotal0', () => {
  it('shows the order currency when the backend sends it', () => {
    expect(fmtOrderTotal0(156, 'CNY', 22, 'en-US')).toContain('156');
  });
  it('falls back to the USD total while the backend lags, never a dash', () => {
    expect(fmtOrderTotal0(undefined, 'CNY', 22, 'en-US')).toBe('$22');
  });
});

// A negative amount carries its sign before the symbol; "$-120" reads as a
// typo on a chip.
describe('negative money', () => {
  it('fmtUSD puts the sign first', () => {
    expect(fmtUSD(-1240)).toBe('-$1,240.00');
    expect(fmtUSD(1240)).toBe('$1,240.00');
  });
  it('fmtUSD0 puts the sign first', () => {
    expect(fmtUSD0(-120)).toBe('-$120');
    expect(fmtUSD0(-0.4)).toBe('$0');
  });
  it('fmtMoney puts the sign first for symbols and ISO codes', () => {
    expect(fmtMoney(-78, 'CNY')).toBe('-¥78.00');
    expect(fmtMoney(-10, 'XYZ')).toBe('-XYZ 10.00');
  });
});

describe('fmtMoney', () => {
  it('formats USD with $ prefix', () => {
    expect(fmtMoney(1234.5, 'USD')).toBe('$1,234.50');
  });
  it('formats CNY with ¥ prefix', () => {
    expect(fmtMoney(78, 'CNY')).toBe('¥78.00');
  });
  it('falls back to ISO code for unknown currency', () => {
    expect(fmtMoney(10, 'XYZ')).toBe('XYZ 10.00');
  });
  it('renders em dash for null', () => {
    expect(fmtMoney(null, 'USD')).toBe('—');
  });
});

// A bank row is shown in the currency it moved in: "−$950.00" for a EUR
// payment states a different amount.
describe('fmtSigned', () => {
  it('signs both ways, USD by default', () => {
    expect(fmtSigned(-1499.99, 'en-US')).toBe('−$1,499.99');
    expect(fmtSigned(18250.5, 'en-US')).toBe('+$18,250.50');
  });
  it('uses the row currency', () => {
    expect(fmtSigned(-950, 'en-US', 'EUR')).toBe('−EUR 950.00');
    expect(fmtSigned(-950, 'en-US', 'CNY')).toBe('−¥950.00');
  });
});
