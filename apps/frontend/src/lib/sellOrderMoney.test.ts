import { describe, expect, it } from 'vitest';
import {
  balanceState, caseLinesValue, conflictText, ebayNet, freeUnits, readConflict, signColor,
} from './sellOrderMoney';

const t = (key: string, vars?: Record<string, string | number>) =>
  key + (vars ? JSON.stringify(vars) : '');

describe('sell order money helpers', () => {
  it('colours a loss red and a gain green', () => {
    expect(signColor(-1374.17)).toBe('var(--neg)');
    expect(signColor(12)).toBe('var(--pos)');
    expect(signColor(0)).toBeUndefined();
    expect(signColor(null)).toBeUndefined();
  });

  it('words a part payment as what remains, not as an error', () => {
    expect(balanceState(1334.41)).toEqual({ key: 'soMoneyRemaining', tone: 'warn', amount: 1334.41 });
    expect(balanceState(0.001)).toEqual({ key: 'soMoneyPaidInFull', tone: 'pos', amount: 0 });
    expect(balanceState(-20)).toEqual({ key: 'soMoneyOverpaid', tone: 'info', amount: 20 });
  });

  it('caps a lot at what other orders leave free', () => {
    expect(freeUnits(11, 11)).toBe(0);
    expect(freeUnits(11, 4)).toBe(7);
    expect(freeUnits(5, undefined)).toBe(5);
    expect(freeUnits(3, 5)).toBe(0);
  });

  it('reads the committed-elsewhere refusal and names its holders', () => {
    const body = {
      error: 'qty 11 exceeds…', code: 'committed_elsewhere',
      conflict: { inventoryId: 'a', requested: 11, free: 0, committed: 11, sellOrderId: 'SO-4004', ebayListingId: null },
    };
    const c = readConflict(body)!;
    expect(c.inventoryId).toBe('a');
    expect(readConflict({ error: 'x' })).toBeNull();
    expect(conflictText(c, t)).toBe(
      'sodConflictLine{"free":0,"committed":11,"holder":"sodConflictHolderSo{\\"id\\":\\"SO-4004\\"}"}');
    const own = { inventoryId: 'a', requested: 10, free: 4, committed: 0, sellOrderId: null, ebayListingId: null };
    expect(conflictText(own, t)).toBe('sodConflictStockLine{"free":4}');
    expect(conflictText({ ...own, free: 0 }, t)).toBe('sodConflictGoneLine');
  });

  it('starts a case amount from what its lines sold for', () => {
    expect(caseLinesValue([{ qty: 4, unitPrice: 238.36 }, { qty: 1, unitPrice: 0.01 }])).toBe(953.45);
  });

  it('nets a listing after fees and cost, and says what it cannot know', () => {
    expect(ebayNet({ qty: 12, price: 18.36, unitCost: 11.07, feeRate: 0.13 })).toEqual({
      gross: 220.32, fees: 28.64, cost: 132.84, net: 58.84, marginPct: 26.7,
    });
    expect(ebayNet({ qty: 2, price: 10, unitCost: null, feeRate: 0.1 })).toMatchObject({ net: null, marginPct: null, fees: 2 });
  });
});
