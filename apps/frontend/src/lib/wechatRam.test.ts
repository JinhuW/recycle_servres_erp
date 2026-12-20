import { describe, it, expect } from 'vitest';
import {
  fillRamSpec, newestQuotes, ramSpecDetail, ramSpecKey, readRamQuotes,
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

  describe('ranks', () => {
    it.each([
      ['2R4', '2Rx4'], ['2rx8', '2Rx8'], ['1R×8', '1Rx8'], ['1R16', '1Rx16'],
      ['4R4', '4Rx4'], ['4DR4', '4Rx4'], ['4DRX4', '4Rx4'], ['4DR×4', '4Rx4'], ['2DR4', '2Rx4'], ['2S2R4', '2S2Rx4'], ['2S2RX4', '2S2Rx4'],
    ])('reads %s as %s', (posted, rank) =>
      expect(readRamQuotes(point({ rank: posted }))[0]!.rank).toBe(rank));
    it('keeps a rank it cannot read as posted, so nothing fills it in', () => {
      const [q] = readRamQuotes(point({ rank: ' 双面x4 ' }));
      expect(q!.rank).toBe('双面X4');
      expect(fillRamSpec(q!, stating(9)).spec.rank).toBe('双面X4');
      expect(ramSpecKey(q!)).not.toBe(ramSpecKey(q0));
    });
    it('treats an empty rank as not stated', () => expect(readRamQuotes(point({ rank: ' ' }))[0]!.rank).toBeNull());
    it('puts a load-reduced module in one group by post and by part number', () => {
      const posted = readRamQuotes(point({ brands: ['三星'], capacityGb: 64, speed: 2666, rank: '4DRX4', partCodes: ['BM2'],
        rawLine: '三星 64G 4DRX4 2666 BM2', rowKeys: ['code:64G BM2'] }))[0]!;
      const byPart = readRamQuotes(point({ brands: [], capacityGb: 64, speed: null, rank: null, ddr: null,
        partCodes: ['M386A8K40BM2-CTD'], rawLine: 'M386A8K40BM2-CTD', rowKeys: ['code:64G BM2'] }))[0]!;
      expect(byPart.rank).toBe('4Rx4');
      expect(ramSpecKey(byPart)).toBe(ramSpecKey(posted));
    });
    it('counts 4R4 and 4DR4 posts of one module together', () => {
      const of = (rank: string) => readRamQuotes(point({ brands: ['海力士'], capacityGb: 64, speed: 2400, rank, rowKeys: ['code:64G CPR'] }))[0]!;
      expect(ramSpecKey(of('4R4'))).toBe(ramSpecKey(of('4DR4')));
      expect(ramSpecKey(of('2S2R4'))).not.toBe(ramSpecKey(of('2R4')));
    });
    it('keeps the posted rank where the part number names none', () => {
      const [q] = readRamQuotes(point({ brands: ['海力士'], capacityGb: 64, speed: 2400, rank: '4DRX4',
        partCodes: ['AJR', 'HMAA8GL7AJR4N-UH'], rawLine: 'SK 64G 4DRX4 2400 AJR | HMAA8GL7AJR4N-UH', rowKeys: ['code:64G AJR'] }));
      expect(q).toMatchObject({ brand: 'SK Hynix', ddr: 'DDR4', speed: 2400, rank: '4Rx4', form: 'server' });
    });
  });

  describe('part numbers', () => {
    const silent = { brands: [], speed: null, rank: null, ddr: null };
    it('mends I386', () =>
      expect(readRamQuotes(point({ ...silent, partCodes: ['I386A8K40BI2-CTD'], rawLine: 'I386A8K40BI2-CTD',
        rowKeys: ['code:64G BI2'] }))[0]).toMatchObject({ brand: 'Samsung', ddr: 'DDR4', speed: 2666, rank: '4Rx4', form: 'server' }));
    it('reads an SK Hynix DDR5 number the short-code scheme does not cover', () =>
      expect(readRamQuotes(point({ ...silent, brands: ['海力士'], speed: 5600, partCodes: ['HMCG94AEBRA102N'],
        rawLine: 'SK 64G 5600 HMCG94AEBRA102N', rowKeys: ['code:64G AEB'] }))[0])
        .toMatchObject({ brand: 'SK Hynix', ddr: 'DDR5', speed: 5600, rank: '2Rx4', form: 'server' }));
    it('reads a Micron number', () =>
      expect(readRamQuotes(point({ ...silent, partCodes: ['MTA36ASF4G72PZ-2G6E1'], rowKeys: ['code:32G 2G6E1'] }))[0])
        .toMatchObject({ brand: 'Micron', ddr: 'DDR4', speed: 2666, rank: '2Rx4', form: 'server' }));
    it('does not match a short code by accident when the post names several', () => {
      const qs = readRamQuotes(point({ ...silent, partCodes: ['HMCG94AEBRA102N', 'MTA36ASF8G72PZ-2G9E1'],
        rowKeys: ['code:64G AEB', 'code:64G BRA', 'code:64G G72', 'code:64G 2G9E1'] }));
      expect(qs.map(q => [q.code, q.brand, q.rank])).toEqual([
        ['AEB', 'SK Hynix', '2Rx4'], ['BRA', null, null], ['G72', null, null], ['2G9E1', 'Micron', '2Rx4'],
      ]);
    });
    it('prefers the number whose scheme names the code', () =>
      expect(readRamQuotes(point({ ...silent, partCodes: ['HMCG88CB2RA102N', 'M393A4K40CB2-CTD'], rowKeys: ['code:32G CB2'] }))[0])
        .toMatchObject({ brand: 'Samsung', ddr: 'DDR4', speed: 2666, rank: '2Rx4' }));
    it('drops a decoded speed its own generation rules out, and keeps the generation', () => {
      const yf = { ...silent, partCodes: ['M393AAG40M3B-CYF'], rowKeys: ['code:128G M3B'] };
      expect(readRamQuotes(point(yf))[0]).toMatchObject({ brand: 'Samsung', ddr: 'DDR4', speed: null });
      expect(readRamQuotes(point({ ...yf, speed: 2933 }))[0]).toMatchObject({ ddr: 'DDR4', speed: 2933 });
      expect(readRamQuotes(point({ ...yf, speed: 1600 }))[0]).toMatchObject({ ddr: 'DDR4', speed: null });
      expect(readRamQuotes(point({ ...yf, speed: 6400, ddr: 'DDR5' }))[0]).toMatchObject({ ddr: 'DDR4', speed: null });
      expect(readRamQuotes(point({ ...silent, partCodes: ['M321R8GA0PB0-CXN'], rowKeys: ['code:64G PB0'] }))[0])
        .toMatchObject({ ddr: 'DDR5', speed: 6400 });
    });
    it('uses the post where two numbers for one code disagree, and null where it is silent', () => {
      const two = { partCodes: ['M393A4K40CB2-CTD', 'M393A4K40CB2-CVF'], rowKeys: ['code:32G CB2'] };
      expect(readRamQuotes(point({ ...silent, ...two }))[0])
        .toMatchObject({ brand: 'Samsung', ddr: 'DDR4', speed: null, rank: '2Rx4', form: 'server' });
      expect(readRamQuotes(point({ ...silent, ...two, speed: 2933 }))[0]).toMatchObject({ speed: 2933, rank: '2Rx4' });
    });
  });

  describe('module rates', () => {
    it.each([[19200, 2400], [21300, 2666], [25600, 3200]])('reads %i as %i', (posted, speed) =>
      expect(readRamQuotes(point({ speed: posted, ddr: null }))[0]).toMatchObject({ speed, ddr: 'DDR4' }));
    it('skips DDR3 posted by its module rate', () =>
      expect(readRamQuotes(point({ brands: ['海力士'], capacityGb: 16, speed: 12800, rank: '2R4', ddr: 'DDR3', partCodes: ['AFR'],
        rawLine: 'D3 16G 2R4 12800 AFR', rowKeys: ['code:16G AFR'] }))).toEqual([]));
    it('keeps 6400 as a DDR5 speed, though DDR3-800 is also sold as 6400', () => {
      expect(readRamQuotes(point({ speed: 6400, ddr: null }))[0]).toMatchObject({ speed: 6400, ddr: 'DDR5' });
      expect(readRamQuotes(point({ brands: [], speed: null, rank: null, ddr: null, partCodes: ['M321R8GA0PB0-CXN'],
        rowKeys: ['code:64G PB0'] }))[0]).toMatchObject({ speed: 6400, ddr: 'DDR5' });
      expect(readRamQuotes(point({ speed: 6400, ddr: 'DDR3' }))).toEqual([]);
    });
  });

  it('leaves server or PC open on an x8 module that does not say', () =>
    expect(readRamQuotes(point({ brands: ['海力士'], capacityGb: 16, speed: 2933, rank: '2R8', ddr: null, partCodes: ['WFL'],
      rawLine: 'SK 16G WFL 2933 2R8', rowKeys: ['code:16G WFL'] }))[0])
      .toMatchObject({ brand: 'SK Hynix', ddr: 'DDR4', speed: 2933, rank: '2Rx8', form: null }));

  it.each(['无故障', '无坏', '非全新', '不是全新', '拆机无故障'])('does not read %s as faulty or factory-new', condition =>
    expect(readRamQuotes(point({ condition }))[0]!.usable).toBe(true));
  it.each(['无法维修', '全新无故障', '非全新 坏条', '不良'])('still keeps %s out of the price', condition =>
    expect(readRamQuotes(point({ condition }))[0]!.usable).toBe(false));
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
  const noForm = { ...q0, form: null };
  it('tells a full spec, one missing only server or PC, and one missing more', () => {
    expect(ramSpecDetail(q0)).toBe('full');
    expect(ramSpecDetail(noForm)).toBe('noForm');
    for (const gap of [{ ddr: null }, { brand: null }, { speed: null }, { rank: null }, { speed: null, form: null }]) {
      expect(ramSpecDetail({ ...q0, ...gap })).toBe('partial');
    }
  });
  it('keys a full spec by every field and a partial one by the code only', () => {
    expect(ramSpecKey(q0)).not.toBe(ramSpecKey({ ...q0, speed: 2933 }));
    expect(ramSpecKey({ ...q0, speed: null })).toBe(ramSpecKey({ ...q0, rank: null }));
    expect(ramSpecKey({ ...q0, speed: null })).not.toBe(ramSpecKey({ ...q0, speed: null, brand: 'CXMT' }));
  });
  it('keeps a module with no server or PC apart from both, and from the partial word', () => {
    const keys = [noForm, q0, { ...q0, form: 'pc' as const }, { ...noForm, speed: 2933 }, { ...noForm, speed: null }].map(ramSpecKey);
    expect(new Set(keys).size).toBe(5);
  });
});
