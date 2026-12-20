// Client for Monitors ▸ WeChat (/api/wechat-market, manager-only): the daily
// memory-module report memtrade pushes from the team's WeChat groups, and the
// pure helpers the page sorts and formats it with.

import { WECHAT_POLL_LATE_MS } from '@recycle-erp/shared';
import type {
  WechatActivity,
  WechatDay,
  WechatDaysAnswer,
  WechatEvidence,
  WechatHistoryDay,
  WechatMood,
  WechatPrice,
  WechatPriceBucket,
  WechatRamDdr,
  WechatRamPopular,
  WechatRerun,
  WechatRow,
  WechatRowKind,
  WechatRunNowAnswer,
  WechatSettings,
  WechatSide,
  WechatWarningAck,
} from '@recycle-erp/shared';
import { api } from './api';
import { matchesTerms, queryTerms } from './fleetView';

const q = encodeURIComponent;

export const wechatApi = {
  days: () => api.get<WechatDaysAnswer>('/api/wechat-market/days'),
  day: (date: string, kind: WechatRowKind) =>
    api.get<{ day: WechatDay; rows: WechatRow[] }>(`/api/wechat-market/days/${q(date)}?kind=${kind}`),
  evidence: (date: string, kind: WechatRowKind, key: string, side?: WechatSide) =>
    api.get<{ points: WechatEvidence[]; limit: number }>(
      `/api/wechat-market/days/${q(date)}/points?kind=${kind}&key=${q(key)}${side ? `&side=${side}` : ''}`,
    ),
  popular: (date: string, ddr: WechatRamDdr) =>
    api.get<WechatRamPopular>(`/api/wechat-market/days/${q(date)}/popular?ddr=${ddr}`),
  history: (kind: WechatRowKind, key: string, until: string, days = 30) =>
    api.get<{ history: WechatHistoryDay[] }>(
      `/api/wechat-market/history?kind=${kind}&key=${q(key)}&until=${q(until)}&days=${days}`,
    ).then(r => r.history),
  rerun: (date: string) =>
    api.post<{ rerun: WechatRerun }>(`/api/wechat-market/days/${q(date)}/rerun`, {}).then(r => r.rerun),
  runNow: () => api.post<WechatRunNowAnswer>('/api/wechat-market/run-now', {}),
  rerunStatus: (date: string) =>
    api.get<{ rerun: WechatRerun | null }>(`/api/wechat-market/days/${q(date)}/rerun`).then(r => r.rerun),
  ackWarning: (date: string, warning: string, acked: boolean) =>
    api.put<{ warningAcks: WechatWarningAck[] }>(`/api/wechat-market/days/${q(date)}/warning-acks`, { warning, acked })
      .then(r => r.warningAcks),
  activity: (until: string, days: number) =>
    api.get<WechatActivity>(`/api/wechat-market/activity?until=${q(until)}&days=${days}`),
  settings: () => api.get<WechatSettings>('/api/wechat-market/settings'),
  saveSettings: (summaryPrompt: string | null) =>
    api.put<WechatSettings>('/api/wechat-market/settings', { summaryPrompt }),
};

export const rerunOpen = (r: WechatRerun | null): boolean => r?.status === 'queued' || r?.status === 'running';

// A queued request memtrade isn't coming for: it last asked for work too long ago.
export const rerunStalled = (r: WechatRerun | null, now = Date.now()): boolean =>
  r?.status === 'queued' && (!r.pollSeenAt || now - Date.parse(r.pollSeenAt) > WECHAT_POLL_LATE_MS);

// The board leads with the brands the team trades most; memtrade writes an
// unbranded quote as 未注明, and those go last.
export const UNBRANDED = '未注明';
const BRAND_ORDER = ['三星', '海力士', '镁光', '长鑫'];

// A quote can be unbranded as null or as 未注明; both are the same group.
const brandOf = (r: WechatRow): string => r.brand ?? UNBRANDED;

export function brandRank(brand: string | null): number {
  if (!brand || brand === UNBRANDED) return 99;
  const i = BRAND_ORDER.indexOf(brand);
  return i >= 0 ? i : 50;
}

export const hasPrice = (r: WechatRow) => r.buy.prices.length > 0 || r.sell.prices.length > 0;

/** Brand, then bigger and faster modules first, a code-less line ahead of its coded ones. */
export function boardOrder(a: WechatRow, b: WechatRow): number {
  return brandRank(a.brand) - brandRank(b.brand)
    || brandOf(a).localeCompare(brandOf(b))
    || (b.capacityGb ?? 0) - (a.capacityGb ?? 0)
    || (b.speed ?? 0) - (a.speed ?? 0)
    || (a.code ?? '').localeCompare(b.code ?? '');
}

/** Traders on the line, both sides; the spec and code lists rank by it. */
export const traders = (r: WechatRow) => r.buy.senders + r.sell.senders;

/** Everything the search box may match a line on: what its name and spec
 *  read, and its part numbers. The terms match as on the fleet pages. */
export function wechatHaystack(r: WechatRow): string {
  return [r.key, r.brand, r.ddr, r.code, ...r.partNumbers, ...r.ranks].filter(Boolean).join(' ');
}

// The Refine panel's rows. Spec and part-code lines add up across brands, so
// memtrade gives them none to filter by.
export type Facet = 'ddr' | 'speed' | 'brand' | 'capacity' | 'form' | 'rank';
export const FACETS: Record<WechatRowKind, readonly Facet[]> = {
  quote: ['ddr', 'speed', 'brand', 'capacity', 'form', 'rank'],
  spec: ['ddr', 'speed', 'capacity', 'form', 'rank'],
  code: ['ddr', 'speed', 'capacity', 'form', 'rank'],
};
export type FacetPicks = Partial<Record<Facet, string[]>>;

/** The values a line files under; a line can list several ranks. */
export function facetValues(r: WechatRow, f: Facet): string[] {
  switch (f) {
    case 'ddr': return r.ddr ? [r.ddr] : [];
    case 'speed': return r.speed === null ? [] : [String(r.speed)];
    case 'brand': return [brandOf(r)];
    case 'capacity': return r.capacityGb === null ? [] : [String(r.capacityGb)];
    case 'form': return r.formFactor ? [r.formFactor] : [];
    case 'rank': return r.ranks;
  }
}

/** Any picked value within a facet, every facet with picks. */
function matchesPicks(r: WechatRow, picks: FacetPicks, skip?: Facet): boolean {
  return (Object.keys(picks) as Facet[]).every(f => {
    const want = picks[f];
    return f === skip || !want?.length || facetValues(r, f).some(v => want.includes(v));
  });
}

/** Lines per value of each facet, under the other facets' picks. */
export function facetCounts(
  rows: readonly WechatRow[], facets: readonly Facet[], picks: FacetPicks,
): Record<Facet, Record<string, number>> {
  const out = Object.fromEntries(facets.map(f => [f, {}])) as Record<Facet, Record<string, number>>;
  for (const f of facets) {
    for (const r of rows) {
      if (!matchesPicks(r, picks, f)) continue;
      for (const v of facetValues(r, f)) out[f][v] = (out[f][v] ?? 0) + 1;
    }
  }
  return out;
}

const FORM_ORDER = ['server', 'pc'];
/** A facet's chips in reading order: brands as the board sorts them. */
export function facetOrder(f: Facet, values: string[]): string[] {
  const by: Record<Facet, (a: string, b: string) => number> = {
    ddr: (a, b) => a.localeCompare(b, undefined, { numeric: true }),
    speed: (a, b) => Number(a) - Number(b),
    brand: (a, b) => brandRank(a) - brandRank(b) || a.localeCompare(b),
    capacity: (a, b) => Number(a) - Number(b),
    form: (a, b) => FORM_ORDER.indexOf(a) - FORM_ORDER.indexOf(b),
    rank: (a, b) => a.localeCompare(b, undefined, { numeric: true }),
  };
  return [...values].sort(by[f]);
}

export function fmtPrice(value: number, bucket: WechatPriceBucket, locale: string): string {
  const n = new Intl.NumberFormat(locale, { maximumFractionDigits: value < 100 ? 2 : 0 }).format(value);
  return bucket === 'USD' ? `$${n}` : `¥${n}`;
}

// The tax basis a bucket stands for; plain RMB and USD quotes said nothing.
export const BUCKET_TAX_KEY: Record<WechatPriceBucket, string | null> = {
  RMB含税: 'wxTaxIncl',
  RMB未税: 'wxTaxExcl',
  RMB: null,
  USD: null,
};

// Every basis by name, where a price is shown away from its own cell.
export const BUCKET_LABEL_KEY: Record<WechatPriceBucket, string> = {
  RMB含税: 'wxTaxIncl',
  RMB未税: 'wxTaxExcl',
  RMB: 'wxTaxUnstated',
  USD: 'wxUsd',
};

/** "15,800–17,200", or null for a single quote. */
export function fmtRange(p: WechatPrice, locale: string): string | null {
  if (p.min === p.max) return null;
  return `${fmtPrice(p.min, p.bucket, locale)}–${fmtPrice(p.max, p.bucket, locale)}`;
}

// memtrade's supply/demand read of a line, as i18n keys.
export const SIGNAL_KEY: Record<string, string> = {
  紧缺: 'wxSignalShort',
  偏紧: 'wxSignalTight',
  均衡: 'wxSignalBalanced',
  偏松: 'wxSignalLoose',
  过剩: 'wxSignalGlut',
};
// Demand-heavy lines wear the bid's colour, supply-heavy ones the ask's.
export const SIGNAL_TONE: Record<string, 'info' | 'accent' | 'muted'> = {
  紧缺: 'info',
  偏紧: 'info',
  均衡: 'muted',
  偏松: 'accent',
  过剩: 'accent',
};
// The legend's pills, from most wanted to most offered.
export const SIGNALS = Object.keys(SIGNAL_KEY);

// A post's or trader's mood, as i18n keys; bullish wears the bid's colour.
export const MOOD_KEY: Record<WechatMood, string> = {
  bullish: 'wxMoodBullish',
  neutral: 'wxMoodNeutral',
  bearish: 'wxMoodBearish',
};
export const MOOD_HINT_KEY: Record<WechatMood, string> = {
  bullish: 'wxMoodBullishHint',
  neutral: 'wxMoodNeutralHint',
  bearish: 'wxMoodBearishHint',
};

/** A sentiment score as "+25", "−10" or "0". */
export function fmtScore(score: number): string {
  return score > 0 ? `+${score}` : score < 0 ? `−${-score}` : '0';
}

/** Each side's share of a buy/sell pair, as 0–100; null when both are 0. */
export function sideShare(buy: number, sell: number): number | null {
  return buy + sell === 0 ? null : (buy / (buy + sell)) * 100;
}

export type BoardFilter = { pricedOnly: boolean; search: string; signal: string | null; picks: FacetPicks };

/** The board's lines under its filters; the legend counts the same rows bar search and signal. */
export function boardRows(rows: readonly WechatRow[], f: BoardFilter): WechatRow[] {
  const terms = queryTerms(f.search);
  return rows.filter(r =>
    (!f.pricedOnly || hasPrice(r)) && (f.signal === null || r.signal === f.signal)
    && matchesPicks(r, f.picks) && matchesTerms(wechatHaystack(r), terms));
}

/** Lines per known signal; one memtrade has no name for counts nowhere. */
export function signalCounts(rows: readonly WechatRow[]): Record<string, number> {
  const out = Object.fromEntries(SIGNALS.map(s => [s, 0]));
  for (const r of rows) if (r.signal && r.signal in out) out[r.signal]! += 1;
  return out;
}

export type NoteBlock = { bold: boolean; text: string }[];

/** Claude's notes are markdown bullets; only `- ` items and **bold** are used. */
export function parseNotes(summary: string | null): NoteBlock[] {
  if (!summary) return [];
  return summary
    .split('\n')
    .map(l => l.replace(/^\s*(?:[-*•]|\d+\.)\s+/, '').trim())
    .filter(Boolean)
    .map(l => l.split(/\*\*(.+?)\*\*/).map((text, i) => ({ bold: i % 2 === 1, text })).filter(p => p.text));
}

/** Where a line sits between two prices, as a 0–100 share of the row's scale. */
export function ladder(row: Pick<WechatRow, 'buy' | 'sell'>): {
  bucket: WechatPriceBucket;
  bid: { from: number; to: number; at: number } | null;
  ask: { from: number; to: number; at: number } | null;
} | null {
  // Both sides share a scale only in a basis both quote, the same pairing
  // priceSpread makes. Otherwise the side with more quotes is drawn alone.
  let bid: WechatPrice | null = null;
  let ask: WechatPrice | null = null;
  for (const b of row.buy.prices) {
    const s = row.sell.prices.find(p => p.bucket === b.bucket);
    if (s) { bid = b; ask = s; break; }
  }
  if (!bid) {
    const b = row.buy.prices[0] ?? null;
    const s = row.sell.prices[0] ?? null;
    if (b && (!s || b.n >= s.n)) bid = b;
    else ask = s;
  }
  const ps = [bid, ask].filter((p): p is WechatPrice => p !== null);
  if (!ps.length) return null;
  const lo = Math.min(...ps.map(p => p.min));
  const hi = Math.max(...ps.map(p => p.max));
  const span = hi - lo;
  const at = (v: number) => (span === 0 ? 50 : ((v - lo) / span) * 100);
  const seg = (p: WechatPrice | null) => (p ? { from: at(p.min), to: at(p.max), at: at(p.median) } : null);
  return { bucket: ps[0]!.bucket, bid: seg(bid), ask: seg(ask) };
}
