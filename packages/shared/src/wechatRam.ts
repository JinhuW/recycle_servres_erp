// Reads a WeChat trading post into per-code RAM quotes. Only what the post or
// its part number states is kept; a missing detail stays null so a later step
// can fill it from other traders and the page can say "not stated".

import { decodeRamPart, ramSpeedMts, type RamPartSpec } from './ramPartDecode.js';
import { ramShortCode } from './ramShortCode.js';
import { WECHAT_PRICE_BUCKETS, type WechatPoint, type WechatPriceBucket, type WechatSide } from './wechatMarket.js';

/** Bump when the reading rules change; every stored day is rebuilt. */
export const WECHAT_RAM_RULES = 1;

export type WechatRamDdr = 'DDR4' | 'DDR5';
export type WechatRamBrand = 'Samsung' | 'SK Hynix' | 'Micron' | 'CXMT';
export type WechatRamSpec = {
  ddr: WechatRamDdr | null; brand: WechatRamBrand | null; capacityGb: number; code: string;
  speed: number | null; rank: string | null; form: 'server' | 'pc' | null;
};
export type WechatRamQuote = WechatRamSpec & {
  senderId: string; side: WechatSide; lastAt: string; qty: number | null;
  price: number | null; bucket: WechatPriceBucket | null; usable: boolean;
};

const BRAND_WORDS: readonly [string, WechatRamBrand][] = [
  ['三星', 'Samsung'], ['海力士', 'SK Hynix'], ['镁光', 'Micron'], ['长鑫', 'CXMT'],
];
const BRANDS: readonly string[] = BRAND_WORDS.map(([, b]) => b);

const FAULTY = /坏|故障|不良|维修/;
// 拆新 is pulled stock, not factory-new, so it stays out of this list.
const FACTORY_NEW = /全新|原箱|原盒/;

function postBrand(brands: readonly string[]): WechatRamBrand | null {
  const found = new Set(BRAND_WORDS.filter(([w]) => brands.some(b => b.includes(w))).map(([, b]) => b));
  return found.size === 1 ? [...found][0]! : null;
}

function bucketOf(p: WechatPoint): WechatPriceBucket | null {
  if (p.price == null || !p.currency) return null;
  if (p.currency === 'USD') return 'USD';
  return p.tax === '含税' ? 'RMB含税' : p.tax === '未税' ? 'RMB未税' : 'RMB';
}

function rankOf(rank: string | null | undefined): string | null {
  const m = rank?.trim().match(/^(\d)R[x×]?(\d{1,2})$/i);
  return m ? `${m[1]}Rx${m[2]}` : null;
}

/** What a part number says, for the code it names only; it overrides the post. */
function partSpec(p: WechatPoint, code: string, capacityGb: number): RamPartSpec | null {
  for (const raw of p.partCodes) {
    // A leading I stands for M on module numbers the post misspelt.
    const pn = raw.trim().toUpperCase().replace(/^I(?=(?:321|378|393|471))/, 'M');
    const spec = decodeRamPart(pn)?.spec;
    if (!spec?.brand) continue;
    if (ramShortCode({ brand: spec.brand, partNumber: pn }) !== code) continue;
    if (spec.capacity && spec.capacity !== `${capacityGb}GB`) continue;
    return spec;
  }
  return null;
}

function usableFor(p: WechatPoint): boolean {
  const cond = p.condition ?? '';
  return bucketOf(p) != null && !p.priceApprox && p.tax !== '含税' && !FAULTY.test(cond) && !FACTORY_NEW.test(cond);
}

export function readRamQuotes(p: WechatPoint): WechatRamQuote[] {
  const codes = new Map<string, { capacityGb: number; code: string }>();
  for (const key of p.rowKeys) {
    const m = key.match(/^code:(\d+)G (\S+)$/);
    if (m) codes.set(`${m[1]} ${m[2]}`, { capacityGb: Number(m[1]), code: m[2]! });
  }
  const stated = postBrand(p.brands);
  const usable = usableFor(p);
  const bucket = bucketOf(p);
  const out: WechatRamQuote[] = [];

  for (const { capacityGb, code } of codes.values()) {
    const part = partSpec(p, code, capacityGb);
    const partBrand = BRANDS.includes(part?.brand ?? '') ? part!.brand as WechatRamBrand : null;
    const partSpeed = part?.speed ? Number(ramSpeedMts(part.speed)) : NaN;
    const speed = Number.isFinite(partSpeed) ? partSpeed : p.speed;

    const label = part?.generation ?? p.ddr;
    let ddr: WechatRamDdr | null;
    if (speed != null && speed >= 4800) ddr = 'DDR5';
    else if (speed != null && speed >= 2133 && speed <= 3200) ddr = 'DDR4';
    else if (speed != null && speed < 2133) continue;
    else ddr = label === 'DDR4' || label === 'DDR5' ? label : null;
    if (ddr == null && label === 'DDR3') continue;

    const rank = rankOf(part?.rank) ?? rankOf(p.rank);
    const partForm = part?.type ? (part.type === 'Server' ? 'server' : 'pc') : null;
    const form = partForm ?? p.formFactor ?? (rank?.endsWith('x4') ? 'server' : null);

    out.push({
      ddr, brand: partBrand ?? stated, capacityGb, code, speed, rank, form,
      senderId: p.senderId, side: p.direction, lastAt: p.lastAt, qty: p.qty,
      price: p.price, bucket, usable,
    });
  }
  return out;
}

const specFields = (s: WechatRamSpec) =>
  [s.ddr, s.brand, s.capacityGb, s.code, s.speed, s.rank, s.form].join('|');

/** One per trader, side, spec, bucket and `usable`: the newest. */
export function newestQuotes(quotes: readonly WechatRamQuote[]): WechatRamQuote[] {
  const best = new Map<string, WechatRamQuote>();
  for (const q of quotes) {
    const key = [q.senderId, q.side, specFields(q), q.bucket, q.usable].join('~');
    const cur = best.get(key);
    if (!cur || q.lastAt > cur.lastAt) best.set(key, q);
  }
  return [...best.values()];
}

/** One trader stating one spec. */
export type WechatRamFact = WechatRamSpec & { senderId: string };

export const isFullSpec = (s: WechatRamSpec): boolean =>
  s.ddr != null && s.brand != null && s.speed != null && s.rank != null && s.form != null;

/** The full spec, or ddr|brand|capacity|code when a detail is missing. */
export function ramSpecKey(s: WechatRamSpec): string {
  return isFullSpec(s) ? specFields(s) : [s.ddr, s.brand, s.capacityGb, s.code].join('|');
}

const FILL_ORDER = ['brand', 'ddr', 'form', 'speed', 'rank'] as const;
// Nine in ten, compared in integers so 27 of 30 is not lost to rounding.
const FILL_MIN_TRADERS = 3;

/** Fills a missing detail that nine in ten traders of the same code agree on. */
export function fillRamSpec(s: WechatRamSpec, facts: readonly WechatRamFact[]): { spec: WechatRamSpec; filled: boolean } {
  const spec = { ...s };
  let filled = false;
  const sameCode = facts.filter(f => f.capacityGb === s.capacityGb && f.code === s.code);

  for (const field of FILL_ORDER) {
    if (spec[field] != null) continue;
    // A trader who stated two values votes for both, so a split code never looks unanimous.
    const voters = new Map<string | number, Set<string>>();
    for (const f of sameCode) {
      if (f[field] == null || !FILL_ORDER.every(k => spec[k] == null || f[k] == null || f[k] === spec[k])) continue;
      const set = voters.get(f[field]!) ?? new Set<string>();
      set.add(f.senderId);
      voters.set(f[field]!, set);
    }
    let total = 0;
    for (const set of voters.values()) total += set.size;
    const [value, who] = [...voters].sort((a, b) => b[1].size - a[1].size)[0] ?? [];
    if (value == null || who!.size < FILL_MIN_TRADERS || who!.size * 10 < total * 9) continue;
    (spec as Record<string, unknown>)[field] = value;
    filled = true;
  }
  return { spec, filled };
}

export type WechatRamPrice = { bucket: WechatPriceBucket; median: number; traders: number };
export type WechatRamWord = WechatRamSpec & {
  key: string; stated: boolean; // false = the code's "speed or rank not stated" word
  traders: number; buyers: number; sellers: number;
  bid: WechatRamPrice | null; ask: WechatRamPrice | null;
};
export type WechatRamPopular = {
  date: string; ddr: WechatRamDdr; ready: boolean;
  words: WechatRamWord[]; // most traders first, then buyers, then key
  unplaced: number; // traders whose posts give no generation, even after filling
  coverage: { groups: number; priced: number }; // full groups in the 7 days to `date`; those with 3+ usable bidders in one bucket
};
