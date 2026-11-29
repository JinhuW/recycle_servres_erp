import { describe, expect, it } from 'vitest';
import { currentReportDate, priceChange, priceSpread, sentimentLean, type WechatPrice, type WechatRow } from '@recycle-erp/shared';
import {
  boardOrder, boardRows, FACETS, facetCounts, facetOrder, fmtPrice, fmtScore, ladder, parseNotes, sideShare,
  signalCounts, SIGNALS, UNBRANDED, wechatHaystack,
} from './wechatMarket';
import { matchWechatDay, pathToDesktopView, wechatDayPath } from './route';

const price = (median: number, over: Partial<WechatPrice> = {}): WechatPrice =>
  ({ bucket: 'RMB含税', n: 3, min: median - 500, median, max: median + 500, approx: 0, outliers: 0, ...over });

const side = (prices: WechatPrice[] = []) => ({ posts: 1, senders: 1, groups: 1, exposures: 1, qty: 0, prices });

function row(over: Partial<WechatRow>): WechatRow {
  return {
    kind: 'quote', key: 'k', brand: '三星', capacityGb: 64, speed: 5600, code: null, ddr: 'DDR5',
    formFactor: null, ranks: [], partNumbers: [], signal: null, buy: side(), sell: side(), sentiment: null, prev: null,
    ...over,
  };
}

describe('WeChat market board', () => {
  it('sorts brands in trading order, unbranded last, bigger modules first', () => {
    const sorted = [
      row({ key: 'a', brand: UNBRANDED }),
      row({ key: 'b', brand: '海力士', capacityGb: 32 }),
      row({ key: 'c', brand: '三星', capacityGb: 32 }),
      row({ key: 'd', brand: '三星', capacityGb: 64, speed: 4800 }),
      row({ key: 'e', brand: '三星', capacityGb: 64, speed: 5600, code: 'DM0' }),
      row({ key: 'f', brand: '三星', capacityGb: 64, speed: 5600 }),
    ].sort(boardOrder);
    expect(sorted.map(r => r.key)).toEqual(['f', 'e', 'd', 'c', 'b', 'a']);
  });

  it('sorts a quote that says 未注明 with one that says nothing', () => {
    const sorted = [
      row({ key: 'a', brand: UNBRANDED, capacityGb: 32 }),
      row({ key: 'b', brand: null, capacityGb: 64 }),
      row({ key: 'c', brand: '三星' }),
      row({ key: 'd', brand: null, capacityGb: 16 }),
    ].sort(boardOrder);
    expect(sorted.map(r => r.key)).toEqual(['c', 'b', 'a', 'd']);
  });

  it('searches every term anywhere in the key, brand, spec and part numbers', () => {
    const r = row({ key: '三星 64G 5600 DM0', partNumbers: ['M321R8GA0BB0-CQK'], ranks: ['2R4'] });
    const hits = (q: string) => boardRows([r], { pricedOnly: false, search: q, signal: null, picks: {} }).length === 1;
    expect(wechatHaystack(r)).toContain('DDR5');
    expect(hits('m321r8')).toBe(true);
    expect(hits('2r4')).toBe(true);
    expect(hits(' ')).toBe(true);
    // The terms need not sit side by side, nor in one field.
    expect(hits('ddr5 64g')).toBe(true);
    expect(hits('64g ddr5 三星')).toBe(true);
    expect(hits('ddr4 64g')).toBe(false);
    expect(hits('EB2')).toBe(false);
  });

  it('compares prices only within one tax basis', () => {
    expect(priceChange(price(16500), price(15000))).toBeCloseTo(0.1);
    expect(priceChange(price(16500), price(15000, { bucket: 'RMB未税' }))).toBeNull();
    expect(priceChange(price(16500), null)).toBeNull();
    const r = row({
      buy: side([price(14000, { bucket: 'RMB' }), price(15000)]),
      sell: side([price(16000), price(14500, { bucket: 'USD' })]),
    });
    expect(priceSpread(r)).toEqual({ value: 1000, bucket: 'RMB含税' });
  });

  it('lays both sides on one scale when they share a basis', () => {
    const both = ladder(row({ buy: side([price(15000)]), sell: side([price(16000)]) }))!;
    expect(both.bid).toEqual({ from: 0, to: 50, at: 25 });
    expect(both.ask).toEqual({ from: 50, to: 100, at: 75 });
    // Different bases: only the side with more quotes is drawn.
    const apart = ladder(row({
      buy: side([price(15000, { n: 5, bucket: 'RMB' })]),
      sell: side([price(16000, { n: 2 })]),
    }))!;
    expect([apart.bucket, apart.bid !== null, apart.ask]).toEqual(['RMB', true, null]);
    expect(ladder(row({}))).toBeNull();
  });

  it('formats yuan and dollars', () => {
    expect(fmtPrice(16650, 'RMB含税', 'en-US')).toBe('¥16,650');
    expect(fmtPrice(285, 'USD', 'en-US')).toBe('$285');
    expect(fmtPrice(12.5, 'USD', 'en-US')).toBe('$12.5');
  });

  it('reads Claude’s bullets and their bold runs', () => {
    expect(parseNotes('- **64G 5600** 需求最旺\n\n* 供给 **偏松**。')).toEqual([
      [{ bold: true, text: '64G 5600' }, { bold: false, text: ' 需求最旺' }],
      [{ bold: false, text: '供给 ' }, { bold: true, text: '偏松' }, { bold: false, text: '。' }],
    ]);
    expect(parseNotes(null)).toEqual([]);
  });

  it('routes /wechat and one day of it to the page', () => {
    expect(pathToDesktopView('/wechat')).toBe('wechat');
    expect(pathToDesktopView(wechatDayPath('2026-10-21'))).toBe('wechat');
    expect(matchWechatDay('/wechat/2026-10-21')).toEqual({ date: '2026-10-21' });
    expect(matchWechatDay('/wechat/latest')).toBeNull();
    expect(pathToDesktopView('/wechat/latest')).toBe('home');
  });
});

describe('WeChat signal legend', () => {
  const rows = [
    row({ key: 'a', signal: '紧缺', buy: side([price(16000)]) }),
    row({ key: 'b', signal: '紧缺' }),
    row({ key: 'c', signal: '过剩', sell: side([price(15000)]) }),
    row({ key: 'd', signal: null, buy: side([price(9000)]) }),
    row({ key: 'e', signal: '看涨', buy: side([price(9000)]) }),
  ];

  it('lists the five signals from short to glut', () => {
    expect(SIGNALS).toEqual(['紧缺', '偏紧', '均衡', '偏松', '过剩']);
  });

  it('counts known signals only, every one present even at zero', () => {
    expect(signalCounts(rows)).toEqual({ 紧缺: 2, 偏紧: 0, 均衡: 0, 偏松: 0, 过剩: 1 });
  });

  it('filters the board by priced lines, search and signal together', () => {
    const keys = (f: Omit<Parameters<typeof boardRows>[1], 'picks'>) =>
      boardRows(rows, { ...f, picks: {} }).map(r => r.key);
    expect(keys({ pricedOnly: false, search: '', signal: null })).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(keys({ pricedOnly: true, search: '', signal: null })).toEqual(['a', 'c', 'd', 'e']);
    expect(keys({ pricedOnly: true, search: '', signal: '紧缺' })).toEqual(['a']);
    expect(keys({ pricedOnly: false, search: 'c', signal: null })).toEqual(['c']);
  });
});

describe('WeChat refine panel', () => {
  const rows = [
    row({ key: 'a', brand: '三星', ddr: 'DDR5', capacityGb: 64, ranks: ['2R4'] }),
    row({ key: 'b', brand: '海力士', ddr: 'DDR5', capacityGb: 32, ranks: ['1R4', '2R8'] }),
    row({ key: 'c', brand: '三星', ddr: 'DDR4', capacityGb: 32, speed: 3200, formFactor: 'pc', ranks: [] }),
    row({ key: 'd', brand: null, ddr: null, capacityGb: 16, speed: null, formFactor: 'server' }),
  ];
  const keys = (picks: Parameters<typeof boardRows>[1]['picks']) =>
    boardRows(rows, { pricedOnly: false, search: '', signal: null, picks }).map(r => r.key);

  it('matches any pick within a facet and every facet with picks', () => {
    expect(keys({ ddr: ['DDR4', 'DDR5'] })).toEqual(['a', 'b', 'c']);
    expect(keys({ ddr: ['DDR5'], capacity: ['32'] })).toEqual(['b']);
    expect(keys({ ddr: [] })).toEqual(['a', 'b', 'c', 'd']);
    // A line lists every rank it was quoted in.
    expect(keys({ rank: ['2R8'] })).toEqual(['b']);
    expect(keys({ brand: [UNBRANDED] })).toEqual(['d']);
  });

  it('counts each facet under the other facets’ picks, not its own', () => {
    const counts = facetCounts(rows, FACETS.quote, { brand: ['三星'], capacity: ['32'] });
    expect(counts.brand).toEqual({ 三星: 1, 海力士: 1 });
    expect(counts.capacity).toEqual({ 64: 1, 32: 1 });
    expect(counts.ddr).toEqual({ DDR4: 1 });
    expect(counts.form).toEqual({ pc: 1 });
    expect(counts.rank).toEqual({});
  });

  it('offers a brand only on the brand & code board', () => {
    expect(FACETS.quote).toContain('brand');
    expect(FACETS.spec).not.toContain('brand');
    expect(FACETS.code).not.toContain('brand');
  });

  it('orders chips numerically, brands as the board does', () => {
    expect(facetOrder('speed', ['6400', '2933', '10600'])).toEqual(['2933', '6400', '10600']);
    expect(facetOrder('capacity', ['128', '16', '64'])).toEqual(['16', '64', '128']);
    expect(facetOrder('brand', [UNBRANDED, '金士顿', '海力士', '三星'])).toEqual(['三星', '海力士', '金士顿', UNBRANDED]);
    expect(facetOrder('form', ['pc', 'server'])).toEqual(['server', 'pc']);
    expect(facetOrder('ddr', ['DDR5', 'DDR3', 'DDR4'])).toEqual(['DDR3', 'DDR4', 'DDR5']);
  });
});

describe('WeChat market mood and flow (RS-599)', () => {
  it('reads a score as bullish or bearish from ±20, neutral between, nothing without one', () => {
    expect([100, 20, 19, 0, -19, -20, -100].map(sentimentLean))
      .toEqual(['bullish', 'bullish', 'neutral', 'neutral', 'neutral', 'bearish', 'bearish']);
    expect(sentimentLean(null)).toBeNull();
  });

  it('signs a score with a real minus', () => {
    expect([25, 0, -10].map(fmtScore)).toEqual(['+25', '0', '−10']);
  });

  it('splits a buy/sell pair into the buy side\'s share', () => {
    expect(sideShare(1, 3)).toBe(25);
    expect(sideShare(4, 0)).toBe(100);
    expect(sideShare(0, 0)).toBeNull();
  });
});

describe('currentReportDate', () => {
  it('names the day in progress by the 08:00 ET that starts it', () => {
    // EST (UTC−5): 08:00 ET is 13:00Z.
    expect(currentReportDate(new Date('2026-11-29T11:47:00Z'))).toBe('2026-11-28');
    expect(currentReportDate(new Date('2026-11-29T12:59:59Z'))).toBe('2026-11-28');
    expect(currentReportDate(new Date('2026-11-29T13:00:00Z'))).toBe('2026-11-29');
    expect(currentReportDate(new Date('2026-11-29T14:22:50Z'))).toBe('2026-11-29');
    // Late evening ET is already the next UTC day.
    expect(currentReportDate(new Date('2026-11-30T03:00:00Z'))).toBe('2026-11-29');
    // EDT (UTC−4): 08:00 ET is 12:00Z.
    expect(currentReportDate(new Date('2026-10-21T11:59:00Z'))).toBe('2026-10-20');
    expect(currentReportDate(new Date('2026-10-21T12:00:00Z'))).toBe('2026-10-21');
    // Month and year ends.
    expect(currentReportDate(new Date('2027-01-01T12:00:00Z'))).toBe('2026-12-31');
    expect(currentReportDate(new Date('2027-01-01T13:00:00Z'))).toBe('2027-01-01');
  });
});
