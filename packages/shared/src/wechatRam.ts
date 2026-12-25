// Reads a WeChat trading post into per-code RAM quotes. Only what the post or
// its part number states is kept; a missing detail stays null so a later step
// can fill it from other traders and the page can say "not stated".

import { decodeRamPart, ramSpeedMts, type RamPartSpec } from './ramPartDecode.js';
import { canonicalPartNumber } from './partNumberCanon.js';
import { ramShortCode } from './ramShortCode.js';
import { WECHAT_PRICE_BUCKETS, type WechatPoint, type WechatPriceBucket, type WechatSide } from './wechatMarket.js';

/** Bump when the reading rules change; every stored day is rebuilt. */
export const WECHAT_RAM_RULES = 2;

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

const FAULTY = /坏|故障|不良|维修/;
// 拆新 is pulled stock, not factory-new, so it stays out of this list.
const FACTORY_NEW = /全新|原箱|原盒/;
// 无故障 and 非全新 say the opposite of the word inside them.
const DENIED = /(?:无|没有?|非|不是)(?:任何)?(?:坏|故障|不良|维修|全新|原箱|原盒)/g;

function postBrand(brands: readonly string[]): WechatRamBrand | null {
  const found = new Set(BRAND_WORDS.filter(([w]) => brands.some(b => b.includes(w))).map(([, b]) => b));
  return found.size === 1 ? [...found][0]! : null;
}

function bucketOf(p: WechatPoint): WechatPriceBucket | null {
  if (p.price == null || !p.currency) return null;
  if (p.currency === 'USD') return 'USD';
  return p.tax === '含税' ? 'RMB含税' : p.tax === '未税' ? 'RMB未税' : 'RMB';
}

// The D in 4DRx4 (dual-die) is dropped: traders write one module both ways, and
// the code already tells modules apart. 2S2Rx4 is a 3DS stack, a rank of its own.
function rankOf(rank: string | null | undefined): string | null {
  const text = rank?.trim().toUpperCase();
  if (!text) return null;
  const m = text.match(/^(\d(?:S\d)?)D?R[X×*]?(\d{1,2})$/);
  return m ? `${m[1]}Rx${m[2]}` : text;
}

/** MT/s from a speed or a module rate. 6400 is DDR5's speed unless the module is called DDR3. */
function mtsOf(speed: string | number | null | undefined, label: string | null | undefined): number | null {
  if (speed == null) return null;
  if (String(speed) === '6400' && label !== 'DDR3') return 6400;
  const n = Number(ramSpeedMts(String(speed)));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Whether a speed is one the generation is sold at. */
const speedFits = (speed: number, generation: string | null | undefined): boolean =>
  generation === 'DDR4' ? speed >= 2133 && speed <= 3200 : generation === 'DDR5' ? speed >= 4800 : true;

/** Whether a number with no short-code scheme carries the code where its maker puts one. */
function codeInPlace(pn: string, code: string, spec: RamPartSpec, familyLength: number): boolean {
  return spec.brand === 'SK Hynix' ? pn.startsWith(code, 6) : pn.includes(code, familyLength);
}

type PartFacts = {
  brand: WechatRamBrand | null; generation: string | null; speed: number | null;
  rank: string | null; form: 'server' | 'pc' | null;
  misread: boolean; // a speed code decoded to one its own generation rules out
};

/** What the part numbers say, for the code they name only; it overrides the post. */
function partFacts(p: WechatPoint, code: string, capacityGb: number, manyCodes: boolean): PartFacts {
  const named: RamPartSpec[] = [];
  const contained: RamPartSpec[] = [];
  const want = canonicalPartNumber(code);
  for (const raw of p.partCodes) {
    // A leading I stands for M on module numbers the post misspelt.
    const pn = canonicalPartNumber(raw).replace(/^I(?=(?:321|378|386|393|471))/, 'M');
    const decoded = decodeRamPart(pn);
    const spec = decoded?.spec;
    if (!spec?.brand) continue;
    if (spec.capacity && spec.capacity !== `${capacityGb}GB`) continue;
    const short = ramShortCode({ brand: spec.brand, partNumber: pn });
    if (short === code) named.push(spec);
    // Beside other codes, three letters can sit in a number that isn't theirs.
    else if (short == null && (manyCodes ? codeInPlace(pn, want, spec, decoded!.familyLength) : pn.includes(want))) contained.push(spec);
  }
  const specs = named.length ? named : contained;
  // Two numbers that disagree settle nothing, so the post's own word stands.
  const agreed = <V>(read: (s: RamPartSpec) => V | null): V | null => {
    const values = new Set(specs.map(read).filter((v): v is V & {} => v != null));
    return values.size === 1 ? [...values][0]! : null;
  };
  const speedOf = (s: RamPartSpec) => mtsOf(s.speed, s.generation);
  const misreads = (s: RamPartSpec) => { const v = speedOf(s); return v != null && !speedFits(v, s.generation); };
  return {
    misread: specs.some(misreads),
    brand: agreed(s => BRAND_WORDS.find(([, b]) => b === s.brand)?.[1] ?? null),
    generation: agreed(s => s.generation ?? null),
    speed: agreed(s => (misreads(s) ? null : speedOf(s))),
    rank: agreed(s => rankOf(s.rank)),
    form: agreed(s => (s.type ? (s.type === 'Server' ? 'server' : 'pc') : null)),
  };
}

function usableFor(p: WechatPoint): boolean {
  const cond = (p.condition ?? '').replace(DENIED, '');
  return bucketOf(p) != null && !p.priceApprox && p.tax !== '含税' && !FAULTY.test(cond) && !FACTORY_NEW.test(cond);
}

export function readRamQuotes(p: WechatPoint): WechatRamQuote[] {
  const codes = new Map<string, { capacityGb: number; code: string }>();
  for (const key of p.rowKeys) {
    const m = key.match(/^code:(\d+)G (\S+)$/);
    if (m) codes.set(`${m[1]} ${m[2]}`, { capacityGb: Number(m[1]), code: m[2]! });
  }
  const stated = postBrand(p.brands);
  const manyCodes = new Set([...codes.values()].map(c => c.code)).size > 1;
  const usable = usableFor(p);
  const bucket = bucketOf(p);
  const out: WechatRamQuote[] = [];

  for (const { capacityGb, code } of codes.values()) {
    const part = partFacts(p, code, capacityGb, manyCodes);
    const label = part.generation ?? p.ddr;
    const posted = mtsOf(p.speed, label);
    // The speed decides the generation below, so one that fights the part's can't stand in for a misread.
    const speed = part.speed ?? (part.misread && posted != null && !speedFits(posted, part.generation) ? null : posted);

    let ddr: WechatRamDdr | null;
    if (speed != null && speed >= 4800) ddr = 'DDR5';
    else if (speed != null && speed >= 2133 && speed <= 3200) ddr = 'DDR4';
    else if (speed != null && speed < 2133) continue;
    else ddr = label === 'DDR4' || label === 'DDR5' ? label : null;
    if (ddr == null && label === 'DDR3') continue;

    const rank = part.rank ?? rankOf(p.rank);
    const form = part.form ?? p.formFactor ?? (rank?.endsWith('x4') ? 'server' : null);

    out.push({
      ddr, brand: part.brand ?? stated, capacityGb, code, speed, rank, form,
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

/**
 * How much of a spec is known. `noForm` lacks only server or PC and is still a
 * group with prices; `partial` lacks more and shares its code's unpriced word.
 */
export type WechatRamDetail = 'full' | 'noForm' | 'partial';

export function ramSpecDetail(s: WechatRamSpec): WechatRamDetail {
  if (s.ddr == null || s.brand == null || s.speed == null || s.rank == null) return 'partial';
  return s.form == null ? 'noForm' : 'full';
}

/** Every field, or ddr|brand|capacity|code for a partial spec. */
export function ramSpecKey(s: WechatRamSpec): string {
  return ramSpecDetail(s) !== 'partial' ? specFields(s) : [s.ddr, s.brand, s.capacityGb, s.code].join('|');
}

const FILL_ORDER = ['brand', 'ddr', 'form', 'speed', 'rank'] as const;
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
    // Nine in ten, compared in integers so 27 of 30 is not lost to rounding.
    if (value == null || who!.size < FILL_MIN_TRADERS || who!.size * 10 < total * 9) continue;
    (spec as Record<string, unknown>)[field] = value;
    filled = true;
  }
  return { spec, filled };
}

export type WechatRamPrice = { bucket: WechatPriceBucket; median: number; traders: number };
export type WechatRamTrend = 'up' | 'down' | 'flat';
export type WechatRamWord = WechatRamSpec & {
  key: string; detail: WechatRamDetail; // a partial word has no speed, rank, form or price
  traders: number; buyers: number; sellers: number; // different people over the whole window
  bid: WechatRamPrice | null; ask: WechatRamPrice | null; // from the last 7 days only
  daily: (number | null)[]; // traders per day, oldest first, one per window day; null for a day not built
  trend: WechatRamTrend; // the last 7 days against the 7 before
};
export type WechatRamPopular = {
  from: string; date: string; // the window, both ends included; `date` is the newest day
  ddr: WechatRamDdr; ready: boolean;
  words: WechatRamWord[]; // most traders first, then buyers, then key
  unplaced: number; // traders whose posts give no generation, even after filling
  coverage: { groups: number; priced: number }; // full and noForm groups in the 7 days to `date`; those with 3+ usable bidders in one bucket
};
