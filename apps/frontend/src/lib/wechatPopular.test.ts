import { describe, expect, it } from 'vitest';
import type { WechatRamWord } from '@recycle-erp/shared';
import { cloudWords, ddrFromQuery, sortWords } from './wechatPopular';

const word = (key: string, over: Partial<WechatRamWord> = {}): WechatRamWord => ({
  key, detail: 'full', ddr: 'DDR4', brand: 'Samsung', capacityGb: 32, code: key, speed: 2666, rank: '2Rx4', form: 'server',
  traders: 4, buyers: 2, sellers: 2, bid: null, ask: null, daily: [], trend: 'flat',
  ...over,
});
const all = (blocks: ReturnType<typeof cloudWords>) => blocks.flatMap(b => b.words);
const keys = (words: readonly { key: string }[]) => words.map(w => w.key);

describe('cloudWords', () => {
  it('drops words only one trader posted', () => {
    const words = [word('A', { traders: 2 }), word('B', { traders: 1, buyers: 1, sellers: 1 })];
    expect(keys(all(cloudWords(words, 'traders')))).toEqual(['A']);
  });

  it('keeps the 60 biggest by the chosen measure', () => {
    const words = Array.from({ length: 70 }, (_, i) => word(`W${i}`, { traders: 100 - i, buyers: i + 1, sellers: 1 }));
    const byTraders = keys(all(cloudWords(words, 'traders')));
    expect(byTraders).toHaveLength(60);
    expect(byTraders).toContain('W0');
    expect(byTraders).not.toContain('W69');
    const byBuyers = keys(all(cloudWords(words, 'buyers')));
    expect(byBuyers).toHaveLength(60);
    expect(byBuyers).toContain('W69');
    expect(byBuyers).not.toContain('W0');
  });

  it('sizes by the square root of the measure, 44 at most and 14 at least', () => {
    const [a, b, c] = all(cloudWords([
      word('A', { traders: 100 }), word('B', { traders: 25 }), word('C', { traders: 2 }),
    ], 'traders'));
    expect(a!.size).toBe(44);
    expect(b!.size).toBe(22);
    expect(c!.size).toBe(14);
  });

  it('leaves out words nobody on the chosen side posted', () => {
    const words = [word('A', { buyers: 9, sellers: 0, traders: 9 }), word('B', { buyers: 1, sellers: 3 })];
    const shown = all(cloudWords(words, 'sellers'));
    expect(keys(shown)).toEqual(['B']);
    expect(shown[0]!.size).toBe(44);
  });

  it('leans at 60% and 40% buyers', () => {
    const lean = (buyers: number, sellers: number) =>
      all(cloudWords([word('A', { traders: buyers + sellers, buyers, sellers })], 'traders'))[0]!.lean;
    expect(lean(6, 4)).toBe('buy');
    expect(lean(59, 41)).toBe('even');
    expect(lean(41, 59)).toBe('even');
    expect(lean(4, 6)).toBe('sell');
  });

  it('orders brands by their total and words by size, with unnamed brands last', () => {
    const blocks = cloudWords([
      word('U', { brand: null, traders: 50 }),
      word('S', { brand: 'Samsung', traders: 10 }),
      word('H1', { brand: 'SK Hynix', traders: 6 }),
      word('H2', { brand: 'SK Hynix', traders: 8 }),
    ], 'traders');
    expect(blocks.map(b => b.brand)).toEqual(['SK Hynix', 'Samsung', null]);
    expect(keys(blocks[0]!.words)).toEqual(['H2', 'H1']);
  });
});

describe('sortWords', () => {
  const price = (bucket: 'RMB' | 'RMB未税' | 'USD', median: number) => ({ bucket, median, traders: 3 });

  it('keeps the given order until a column is picked', () => {
    const words = [word('B'), word('A')];
    expect(keys(sortWords(words, { col: '', dir: null }))).toEqual(['B', 'A']);
  });

  it('puts words without a value last both ways', () => {
    const words = [word('N', { speed: null }), word('A', { speed: 2400 }), word('B', { speed: 3200 })];
    expect(keys(sortWords(words, { col: 'speed', dir: 'desc' }))).toEqual(['B', 'A', 'N']);
    expect(keys(sortWords(words, { col: 'speed', dir: 'asc' }))).toEqual(['A', 'B', 'N']);
  });

  it('ranks rising above steady above falling, then by traders', () => {
    const words = [
      word('down', { trend: 'down', traders: 9 }), word('up', { trend: 'up', traders: 2 }),
      word('flatBig', { traders: 8 }), word('flatSmall', { traders: 3 }),
    ];
    expect(keys(sortWords(words, { col: 'trend', dir: 'desc' }))).toEqual(['up', 'flatBig', 'flatSmall', 'down']);
  });

  it('never ranks prices of different tax bases against each other', () => {
    const words = [
      word('usd', { bid: price('USD', 900) }),
      word('low', { bid: price('RMB未税', 100) }),
      word('plain', { bid: price('RMB', 500) }),
      word('high', { bid: price('RMB未税', 800) }),
      word('none'),
    ];
    expect(keys(sortWords(words, { col: 'bid', dir: 'desc' }))).toEqual(['high', 'low', 'plain', 'usd', 'none']);
    expect(keys(sortWords(words, { col: 'bid', dir: 'asc' }))).toEqual(['low', 'high', 'plain', 'usd', 'none']);
  });
});

describe('ddrFromQuery', () => {
  it('reads the address, and nothing else', () => {
    expect(ddrFromQuery(new URLSearchParams('ddr=ddr4'))).toBe('DDR4');
    expect(ddrFromQuery(new URLSearchParams('ddr=ddr5'))).toBe('DDR5');
    expect(ddrFromQuery(new URLSearchParams('ddr=ddr3'))).toBeNull();
    expect(ddrFromQuery(new URLSearchParams(''))).toBeNull();
  });
});
