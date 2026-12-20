import { describe, it, expect } from 'vitest';
import {
  fillRamSpec, isFullSpec, newestQuotes, ramSpecKey, readRamQuotes,
  type WechatPoint, type WechatRamFact, type WechatRamQuote, type WechatRamSpec,
} from '@recycle-erp/shared';

function point(over: Partial<WechatPoint> = {}): WechatPoint {
  return {
    postKey: 'wxid_a|abc', itemIndex: 0, senderId: 'wxid_a', senderName: '老王',
    groupIds: ['g1@chatroom'], firstAt: '2026-12-18T01:00:00Z', lastAt: '2026-12-18T03:00:00Z',
    messages: 2, source: 'llm', direction: 'buy', brands: ['三星'], capacityGb: 32, speed: 2666,
    ddr: 'DDR4', rank: '2R4', formFactor: null, partCodes: [], dateCode: null, condition: null,
    price: 700, priceApprox: false, currency: 'RMB', tax: null, qty: 10, location: null,
    rawLine: '收 三星 32G CB2 700', rowKeys: ['code:32G CB2'], mood: null, urgent: false,
    ...over,
  };
}

const q0: WechatRamQuote = {
  ddr: 'DDR4', brand: 'Samsung', capacityGb: 32, code: 'CB2', speed: 2666, rank: '2Rx4', form: 'server',
  senderId: 'wxid_a', side: 'buy', lastAt: '2026-12-18T03:00:00Z', qty: 10, price: 700, bucket: 'RMB', usable: true,
};
const full: WechatRamFact = {
  ddr: 'DDR4', brand: 'Samsung', capacityGb: 32, code: 'CB2', speed: 2666, rank: '2Rx4', form: 'server', senderId: 't0',
};
// n different traders each stating the spec once.
const stating = (n: number, over: Partial<WechatRamFact> = {}, from = 0): WechatRamFact[] =>
  Array.from({ length: n }, (_, i) => ({ ...full, ...over, senderId: `t${from + i}` }));
const facts27v3: WechatRamFact[] = [...stating(27), ...stating(3, { speed: 2933 }, 100)];
const facts26v4: WechatRamFact[] = [...stating(26), ...stating(4, { speed: 2933 }, 100)];
const bare: WechatRamSpec = {
  ddr: null, brand: null, capacityGb: 32, code: 'CB2', speed: null, rank: null, form: null,
};

describe('readRamQuotes', () => {
  it('reads brand, spec and code', () => {
    const [q] = readRamQuotes(point({ direction: 'buy', brands: ['海力士'], capacityGb: 32, speed: 2666, rank: '2R4', ddr: 'DDR4',
      partCodes: ['AFR'], rowKeys: ['code:32G AFR'], price: 750, currency: 'RMB', tax: null, condition: null }));
    expect(q).toMatchObject({ brand: 'SK Hynix', ddr: 'DDR4', capacityGb: 32, code: 'AFR', speed: 2666, rank: '2Rx4',
      form: 'server', price: 750, bucket: 'RMB', usable: true });
  });
  it('lets a part number fill what the post left out, mending I393', () => {
    const [q] = readRamQuotes(point({ brands: [], capacityGb: 32, speed: null, rank: null, ddr: null,
      partCodes: ['I393A4K40CB2-CTD'], rowKeys: ['code:32G CB2'] }));
    expect(q).toMatchObject({ brand: 'Samsung', ddr: 'DDR4', speed: 2666, rank: '2Rx4', form: 'server' });
  });
  it('lets a full part number win over what the post states, for its own code only', () => {
    const qs = readRamQuotes(point({ brands: ['海力士'], speed: 2400, rank: '1R4', ddr: 'DDR4',
      partCodes: ['M393A4K40CB2-CTD'], rowKeys: ['code:32G CB2', 'code:32G AFR'] }));
    expect(qs[0]).toMatchObject({ code: 'CB2', brand: 'Samsung', speed: 2666, rank: '2Rx4', form: 'server' });
    expect(qs[1]).toMatchObject({ code: 'AFR', brand: 'SK Hynix', speed: 2400, rank: '1Rx4' });
  });
  it('gives a price with no currency no bucket and keeps it out of the price', () =>
    expect(readRamQuotes(point({ price: 750, currency: null }))[0]).toMatchObject({ bucket: null, usable: false }));
  it('reads generation from speed over the label', () =>
    expect(readRamQuotes(point({ speed: 2666, ddr: 'DDR5', rowKeys: ['code:32G CB1'] }))[0]!.ddr).toBe('DDR4'));
  it('gives one quote per code and no brand when two makers are named', () => {
    const qs = readRamQuotes(point({ brands: ['三星', '海力士'], partCodes: ['EB2', 'PB0'], rowKeys: ['code:64G EB2', 'code:64G PB0'] }));
    expect(qs.map(q => [q.code, q.brand])).toEqual([['EB2', null], ['PB0', null]]);
  });
  it('gives each code the maker its own part number names', () => {
    const qs = readRamQuotes(point({ brands: ['三星', '海力士'], speed: null, rank: null, ddr: 'DDR4',
      partCodes: ['M393A4K40CB2-CTD', 'HMA84GR7AFR4N-VK'], rowKeys: ['code:32G CB2', 'code:32G AFR'] }));
    expect(qs.map(q => [q.code, q.brand])).toEqual([['CB2', 'Samsung'], ['AFR', 'SK Hynix']]);
  });
  it.each([[{ priceApprox: true }], [{ tax: '含税' }], [{ condition: '全新' }], [{ condition: '坏条' }], [{ price: null }]])(
    'keeps %o out of the price', o => expect(readRamQuotes(point({ tax: null, condition: null, ...o }))[0]!.usable).toBe(false));
  it('keeps 拆新 usable', () => expect(readRamQuotes(point({ tax: null, condition: '拆新' }))[0]!.usable).toBe(true));
  it('puts a taxed price in its own bucket', () =>
    expect(readRamQuotes(point({ tax: '含税' }))[0]!.bucket).toBe('RMB含税'));
  it('skips DDR3 and items without a code', () => {
    expect(readRamQuotes(point({ speed: 1600, ddr: 'DDR3' }))).toEqual([]);
    expect(readRamQuotes(point({ rowKeys: ['spec:64G 5600'] }))).toEqual([]);
  });
  it('takes capacity from the code row, not the post', () =>
    expect(readRamQuotes(point({ capacityGb: 16, rowKeys: ['code:64G EB2'] }))[0]!.capacityGb).toBe(64));
});

describe('newestQuotes', () => {
  it('keeps each trader\'s newest quote', () => {
    const a = { ...q0, price: 700, lastAt: '2026-12-18T01:00:00Z' }, b = { ...q0, price: 720, lastAt: '2026-12-18T05:00:00Z' };
    expect(newestQuotes([b, a])).toEqual([b]);
  });
  it('keeps both sides and both prices of one trader apart', () => {
    const sell = { ...q0, side: 'sell' as const }, unusable = { ...q0, usable: false };
    expect(newestQuotes([q0, sell, unusable])).toHaveLength(3);
  });
});

describe('fillRamSpec', () => {
  it('fills a detail nine in ten agree on', () => expect(fillRamSpec(bare, facts27v3).spec.speed).toBe(2666));
  it('leaves it when they don\'t', () => expect(fillRamSpec(bare, facts26v4).spec.speed).toBeNull());
  it('needs three traders', () => expect(fillRamSpec(bare, stating(2)).spec.rank).toBeNull());
  it('never contradicts what was said', () =>
    expect(fillRamSpec({ ...bare, brand: 'CXMT' }, facts27v3).filled).toBe(false));
  it('fills every field in turn and says so', () => {
    const r = fillRamSpec(bare, stating(3));
    expect(r).toEqual({ spec: { ...bare, ddr: 'DDR4', brand: 'Samsung', speed: 2666, rank: '2Rx4', form: 'server' }, filled: true });
  });
  it('counts a trader once however many specs they stated', () => {
    const twoRanks = ['t0', 't1'].flatMap((senderId) => [{ ...full, senderId }, { ...full, senderId, rank: '1Rx4' }]);
    expect(fillRamSpec(bare, twoRanks).spec.speed).toBeNull();
  });
  it('never looks unanimous when traders state two speeds', () => {
    const both = ['t0', 't1', 't2'].flatMap((senderId) => [{ ...full, senderId }, { ...full, senderId, speed: 2400 }]);
    expect(fillRamSpec(bare, both).spec.speed).toBeNull();
  });
  it('ignores facts for another code', () =>
    expect(fillRamSpec(bare, stating(3, { code: 'CB1' })).filled).toBe(false));
});

describe('spec keys', () => {
  it('calls a spec full only when nothing is missing', () => {
    expect(isFullSpec(q0)).toBe(true);
    expect(isFullSpec({ ...q0, speed: null })).toBe(false);
  });
  it('keys a full spec by every field and a partial one by the code only', () => {
    expect(ramSpecKey(q0)).not.toBe(ramSpecKey({ ...q0, speed: 2933 }));
    expect(ramSpecKey({ ...q0, speed: null })).toBe(ramSpecKey({ ...q0, rank: null }));
    expect(ramSpecKey({ ...q0, speed: null })).not.toBe(ramSpecKey({ ...q0, speed: null, brand: 'CXMT' }));
  });
});
