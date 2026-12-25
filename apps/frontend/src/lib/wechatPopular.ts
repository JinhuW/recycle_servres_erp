// The past 30 days' popular RAM (Monitors ▸ WeChat ▸ Popular): which words the cloud
// shows, how big each is, and the list's order.

import {
  WECHAT_PRICE_BUCKETS, type WechatRamBrand, type WechatRamDdr, type WechatRamPrice, type WechatRamWord,
} from '@recycle-erp/shared';
import type { SortState } from '../components/SortTh';

export type CloudMeasure = 'traders' | 'buyers' | 'sellers';
export type CloudWord = WechatRamWord & { size: number; lean: 'buy' | 'even' | 'sell' };
export type CloudBlock = { brand: WechatRamBrand | null; words: CloudWord[] };

const MAX_WORDS = 60;
const MIN_TRADERS = 2;
const MAX_PX = 44;
const MIN_PX = 14;

export function ddrFromQuery(q: URLSearchParams): WechatRamDdr | null {
  const v = q.get('ddr');
  return v === 'ddr4' ? 'DDR4' : v === 'ddr5' ? 'DDR5' : null;
}

function leanOf(w: WechatRamWord): CloudWord['lean'] {
  const share = w.buyers / (w.buyers + w.sellers);
  return share >= 0.6 ? 'buy' : share <= 0.4 ? 'sell' : 'even';
}

export function cloudWords(words: readonly WechatRamWord[], by: CloudMeasure): CloudBlock[] {
  const top = words
    .filter(w => w.traders >= MIN_TRADERS && w[by] >= 1)
    .sort((a, b) => b[by] - a[by])
    .slice(0, MAX_WORDS);
  const most = top[0]?.[by] ?? 1;
  const blocks = new Map<WechatRamBrand | null, CloudWord[]>();
  for (const w of top) {
    const size = Math.max(MIN_PX, Math.round(MAX_PX * Math.sqrt(w[by] / most)));
    const block = blocks.get(w.brand) ?? [];
    block.push({ ...w, size, lean: leanOf(w) });
    blocks.set(w.brand, block);
  }
  const total = (b: CloudBlock) => b.words.reduce((sum, w) => sum + w[by], 0);
  return [...blocks]
    .map(([brand, list]) => ({ brand, words: list }))
    .sort((a, b) => Number(a.brand === null) - Number(b.brand === null) || total(b) - total(a));
}

const TREND_ORDER = { down: 0, flat: 1, up: 2 } as const;

const SORT_VALUE: Record<string, (w: WechatRamWord) => string | number | null> = {
  module: w => `${w.code} ${w.capacityGb}`,
  brand: w => w.brand,
  speed: w => w.speed,
  rank: w => w.rank,
  traders: w => w.traders,
  buyers: w => w.buyers,
  sellers: w => w.sellers,
  // Rising, steady, falling; ties by how many traded it.
  trend: w => TREND_ORDER[w.trend] * 10_000 + w.traders,
};

/** A price column sorts within each tax basis: across them the figures don't compare. */
function comparePrices(a: WechatRamPrice, b: WechatRamPrice, dir: number): number {
  return WECHAT_PRICE_BUCKETS.indexOf(a.bucket) - WECHAT_PRICE_BUCKETS.indexOf(b.bucket) || (a.median - b.median) * dir;
}

/** The list's rows in the picked order; a word without the value goes last either way. */
export function sortWords(words: readonly WechatRamWord[], sort: SortState): WechatRamWord[] {
  if (sort.dir === null) return [...words];
  const dir = sort.dir === 'asc' ? 1 : -1;
  const { col } = sort;
  if (col === 'bid' || col === 'ask') {
    return [...words].sort((a, b) => {
      const [x, y] = [a[col], b[col]];
      return x && y ? comparePrices(x, y, dir) : Number(!x) - Number(!y);
    });
  }
  const value = SORT_VALUE[col]!;
  return [...words].sort((a, b) => {
    const [x, y] = [value(a), value(b)];
    if (x === null || y === null) return Number(x === null) - Number(y === null);
    if (typeof x === 'number' && typeof y === 'number') return (x - y) * dir;
    return String(x).localeCompare(String(y), 'en', { numeric: true }) * dir;
  });
}
