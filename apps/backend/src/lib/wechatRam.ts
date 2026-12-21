import type { Sql } from 'postgres';
import {
  WECHAT_PRICE_BUCKETS, WECHAT_RAM_RULES, fillRamSpec, newestQuotes, ramSpecDetail, ramSpecKey, readRamQuotes, shiftDate,
  type WechatPoint, type WechatPriceBucket, type WechatRamDdr, type WechatRamDetail, type WechatRamFact, type WechatRamPopular,
  type WechatRamPrice, type WechatRamSpec, type WechatRamTrend, type WechatRamWord,
} from '@recycle-erp/shared';
import type { SqlLike } from '../db';
import { log } from './log';

const FIRST_PASS_MS = 30_000;
const HOUR_MS = 60 * 60 * 1000;

/** Rebuilds one day's quotes from its points. The caller holds the day's row lock. */
export async function buildRamDayTx(tx: SqlLike, date: string): Promise<number> {
  const rows = await tx<(Omit<WechatPoint, 'lastAt' | 'price'> & { lastAt: Date; price: string | null })[]>`
    SELECT sender_id AS "senderId", last_at AS "lastAt", direction, brands, capacity_gb AS "capacityGb",
           speed, ddr, rank, form_factor AS "formFactor", part_codes AS "partCodes", condition, price,
           price_approx AS "priceApprox", currency, tax, qty, row_keys AS "rowKeys"
      FROM wechat_market_points
     WHERE report_date = ${date}
  `;
  // Only the fields the reader looks at are selected.
  const points = rows.map((r) => ({
    ...r, lastAt: r.lastAt.toISOString(), price: r.price === null ? null : Number(r.price),
  })) as unknown as WechatPoint[];
  const quotes = newestQuotes(points.flatMap(readRamQuotes));

  await tx`DELETE FROM wechat_ram_quotes WHERE report_date = ${date}`;
  if (quotes.length) {
    await tx`
      INSERT INTO wechat_ram_quotes (
        report_date, sender_id, side, ddr, brand, capacity_gb, code, speed, rank, form,
        bucket, usable, price, qty, last_at
      )
      SELECT ${date}, q.sender_id, q.side, q.ddr, q.brand, q.capacity_gb, q.code, q.speed, q.rank, q.form,
             q.bucket, q.usable, q.price, q.qty, q.last_at
        FROM jsonb_to_recordset(${tx.json(quotes.map((q) => ({
          sender_id: q.senderId, side: q.side, ddr: q.ddr, brand: q.brand, capacity_gb: q.capacityGb,
          code: q.code, speed: q.speed, rank: q.rank, form: q.form, bucket: q.bucket, usable: q.usable,
          price: q.price, qty: q.qty, last_at: q.lastAt,
        })) as never)}::jsonb)
          AS q(sender_id text, side text, ddr text, brand text, capacity_gb int, code text, speed int,
               rank text, form text, bucket text, usable boolean, price numeric, qty int, last_at timestamptz)
    `;
  }
  await tx`UPDATE wechat_market_days SET ram_rules = ${WECHAT_RAM_RULES} WHERE report_date = ${date}`;
  return quotes.length;
}

/** Builds every fully stored day not built at the current rules; returns how many. */
export async function buildStaleRamDays(sql: Sql): Promise<number> {
  const days = await sql<{ date: string }[]>`
    SELECT to_char(report_date, 'YYYY-MM-DD') AS date
      FROM wechat_market_days
     WHERE ram_rules IS DISTINCT FROM ${WECHAT_RAM_RULES} AND stored_points >= point_count
     ORDER BY report_date DESC
  `;
  let built = 0;
  for (const { date } of days) {
    try {
      const did = await sql.begin(async (tx) => {
        // A push of the day, or the last batch, may have built it or replaced it since the list.
        const [day] = await tx<{ ok: boolean }[]>`
          SELECT (ram_rules IS DISTINCT FROM ${WECHAT_RAM_RULES} AND stored_points >= point_count) AS ok
            FROM wechat_market_days WHERE report_date = ${date} FOR NO KEY UPDATE
        `;
        if (!day?.ok) return false;
        await buildRamDayTx(tx, date);
        return true;
      });
      if (did) built++;
    } catch (e) {
      log.child({ date }).error('wechat ram day build failed', e);
    }
  }
  return built;
}

export function startWechatRamLoop(sql: Sql): { stop(): void } {
  // Hourly because an old instance still draining can take a push without building it.
  const run = async () => {
    try {
      const built = await buildStaleRamDays(sql);
      if (built > 0) log.info('built wechat ram days', { built });
    } catch (e) {
      log.error('wechat ram back-fill failed', e);
    }
  };
  const first = setTimeout(run, FIRST_PASS_MS);
  const handle = setInterval(run, HOUR_MS);
  first.unref?.();
  handle.unref?.();
  return { stop() { clearTimeout(first); clearInterval(handle); } };
}

type SpecRow = {
  ddr: WechatRamDdr | null; brand: WechatRamSpec['brand']; capacityGb: number; code: string;
  speed: number | null; rank: string | null; form: WechatRamSpec['form'];
};
type DayQuote = SpecRow & {
  day: string; senderId: string; side: 'buy' | 'sell'; bucket: WechatPriceBucket | null; usable: boolean;
  price: string | null; lastAt: Date;
};
type WindowRow = SpecRow & { senderId: string; bid: boolean; bucket: WechatPriceBucket | null };

const PRICE_OUTLIER = 2.5;
const PRICED_BIDDERS = 3;
const COVERAGE_DAYS = 7;
const FILL_DAYS = 30;
const WINDOW_DAYS = 30;
const TREND_DAYS = 7;
// A move smaller than a quarter, or than two people, is noise at these counts.
const TREND_RATIO = 1.25;
const TREND_MIN = 2;

const specOf = (r: SpecRow): WechatRamSpec => ({
  ddr: r.ddr, brand: r.brand, capacityGb: r.capacityGb, code: r.code, speed: r.speed, rank: r.rank, form: r.form,
});
const specId = (r: SpecRow) => [r.ddr, r.brand, r.capacityGb, r.code, r.speed, r.rank, r.form].join('|');

function median(sorted: number[]): number {
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Each trader's newest usable price in the bucket most traders used; the median of those within 2.5x of the first median. */
function priceOf(quotes: readonly DayQuote[]): WechatRamPrice | null {
  const newest = new Map<WechatPriceBucket, Map<string, DayQuote>>();
  for (const q of quotes) {
    if (!q.usable || !q.bucket || q.price == null) continue;
    const byTrader = newest.get(q.bucket) ?? new Map<string, DayQuote>();
    const cur = byTrader.get(q.senderId);
    if (!cur || q.lastAt > cur.lastAt) byTrader.set(q.senderId, q);
    newest.set(q.bucket, byTrader);
  }
  let best: WechatPriceBucket | null = null;
  for (const b of WECHAT_PRICE_BUCKETS) {
    if (newest.has(b) && (best == null || newest.get(b)!.size > newest.get(best)!.size)) best = b;
  }
  if (best == null) return null;
  const prices = [...newest.get(best)!.values()].map((q) => Number(q.price)).sort((a, b) => a - b);
  const first = median(prices);
  const kept = prices.filter((p) => p <= first * PRICE_OUTLIER && p >= first / PRICE_OUTLIER);
  return { bucket: best, median: Math.round(median(kept) * 100) / 100, traders: kept.length };
}

const countTraders = (qs: readonly { senderId: string }[]) => new Set(qs.map((q) => q.senderId)).size;

function trendOf(recent: number, before: number): WechatRamTrend {
  if (recent >= before * TREND_RATIO && recent - before >= TREND_MIN) return 'up';
  if (before >= recent * TREND_RATIO && before - recent >= TREND_MIN) return 'down';
  return 'flat';
}

/** A generation's popular modules over the 30 days to `date`; a `date` not fully built answers `ready: false`. */
export async function readPopularRam(sql: Sql, date: string, ddr: WechatRamDdr): Promise<WechatRamPopular | null> {
  const [day] = await sql<{ ready: boolean }[]>`
    SELECT (ram_rules IS NOT DISTINCT FROM ${WECHAT_RAM_RULES} AND stored_points >= point_count) AS ready
      FROM wechat_market_days WHERE report_date = ${date}
  `;
  if (!day) return null;
  const from = shiftDate(date, 1 - WINDOW_DAYS);
  const out: WechatRamPopular = {
    from, date, ddr, ready: day.ready, words: [], unplaced: 0, coverage: { groups: 0, priced: 0 },
  };
  if (!day.ready) return out;

  const from7 = shiftDate(date, 1 - COVERAGE_DAYS);
  const fromFill = shiftDate(date, 1 - Math.max(FILL_DAYS, WINDOW_DAYS));
  // Days built under older rules, or half pushed, are left out of every window.
  const built = sql`(
    SELECT d.report_date FROM wechat_market_days d
     WHERE d.ram_rules IS NOT DISTINCT FROM ${WECHAT_RAM_RULES} AND d.stored_points >= d.point_count
  )`;
  const window = await sql<WindowRow[]>`
    SELECT DISTINCT q.ddr, q.brand, q.capacity_gb AS "capacityGb", q.code, q.speed, q.rank, q.form,
           q.sender_id AS "senderId", (q.side = 'buy' AND q.usable AND q.bucket IS NOT NULL) AS bid, q.bucket
      FROM wechat_ram_quotes q
     WHERE q.report_date BETWEEN ${from7} AND ${date} AND q.report_date IN ${built}
  `;
  const windowQuotes = await sql<DayQuote[]>`
    SELECT to_char(q.report_date, 'YYYY-MM-DD') AS day, q.ddr, q.brand, q.capacity_gb AS "capacityGb", q.code,
           q.speed, q.rank, q.form, q.sender_id AS "senderId", q.side, q.bucket, q.usable, q.price,
           q.last_at AS "lastAt"
      FROM wechat_ram_quotes q
     WHERE q.report_date BETWEEN ${from} AND ${date} AND q.report_date IN ${built}
       AND (q.ddr IS NULL OR q.ddr = ${ddr})
  `;
  const builtDays = new Set((await sql<{ day: string }[]>`
    SELECT to_char(report_date, 'YYYY-MM-DD') AS day FROM ${built} b WHERE report_date BETWEEN ${from} AND ${date}
  `).map((r) => r.day));
  const factRows = await sql<WechatRamFact[]>`
    SELECT DISTINCT q.ddr, q.brand, q.capacity_gb AS "capacityGb", q.code, q.speed, q.rank, q.form,
           q.sender_id AS "senderId"
      FROM wechat_ram_quotes q
     WHERE q.report_date BETWEEN ${fromFill} AND ${date} AND q.report_date IN ${built}
  `;
  // fillRamSpec only ever looks at one capacity and code, so hand it just those.
  const factsByCode = new Map<string, WechatRamFact[]>();
  for (const f of factRows) {
    const k = `${f.capacityGb}|${f.code}`;
    const list = factsByCode.get(k);
    if (list) list.push(f); else factsByCode.set(k, [f]);
  }

  const filledCache = new Map<string, WechatRamSpec>();
  const fill = (r: SpecRow): WechatRamSpec => {
    const id = specId(r);
    let spec = filledCache.get(id);
    if (!spec) { spec = fillRamSpec(specOf(r), factsByCode.get(`${r.capacityGb}|${r.code}`) ?? []).spec; filledCache.set(id, spec); }
    return spec;
  };

  const groups = new Map<string, Map<WechatPriceBucket, Set<string>>>();
  for (const r of window) {
    const spec = fill(r);
    if (spec.ddr !== ddr || ramSpecDetail(spec) === 'partial') continue;
    const key = ramSpecKey(spec);
    const buckets = groups.get(key) ?? new Map<WechatPriceBucket, Set<string>>();
    if (r.bid) {
      const bidders = buckets.get(r.bucket!) ?? new Set<string>();
      bidders.add(r.senderId);
      buckets.set(r.bucket!, bidders);
    }
    groups.set(key, buckets);
  }
  out.coverage = {
    groups: groups.size,
    priced: [...groups.values()].filter((b) => [...b.values()].some((s) => s.size >= PRICED_BIDDERS)).length,
  };

  const words = new Map<string, { spec: WechatRamSpec; detail: WechatRamDetail; quotes: DayQuote[] }>();
  const unplaced = new Set<string>();
  for (const q of windowQuotes) {
    const spec = fill(q);
    if (spec.ddr == null) { unplaced.add(q.senderId); continue; }
    if (spec.ddr !== ddr) continue;
    const detail = ramSpecDetail(spec);
    const shown = detail !== 'partial' ? spec : { ...spec, speed: null, rank: null, form: null };
    const key = ramSpecKey(spec);
    const w = words.get(key) ?? { spec: shown, detail, quotes: [] };
    w.quotes.push(q);
    words.set(key, w);
  }
  out.unplaced = unplaced.size;
  const windowDays = Array.from({ length: WINDOW_DAYS }, (_, i) => shiftDate(from, i));
  const recentFrom = shiftDate(date, 1 - TREND_DAYS);
  const beforeFrom = shiftDate(date, 1 - 2 * TREND_DAYS);
  out.words = [...words].map(([key, w]): WechatRamWord => {
    const buys = w.quotes.filter((q) => q.side === 'buy');
    const sells = w.quotes.filter((q) => q.side === 'sell');
    const priced = w.detail !== 'partial';
    const byDay = new Map<string, Set<string>>();
    for (const q of w.quotes) {
      const set = byDay.get(q.day) ?? new Set<string>();
      set.add(q.senderId);
      byDay.set(q.day, set);
    }
    const recent = w.quotes.filter((q) => q.day >= recentFrom);
    const before = w.quotes.filter((q) => q.day >= beforeFrom && q.day < recentFrom);
    return {
      ...w.spec, key, detail: w.detail,
      traders: countTraders(w.quotes), buyers: countTraders(buys), sellers: countTraders(sells),
      bid: priced ? priceOf(buys.filter((q) => q.day >= from7)) : null,
      ask: priced ? priceOf(sells.filter((q) => q.day >= from7)) : null,
      daily: windowDays.map((d) => (builtDays.has(d) ? byDay.get(d)?.size ?? 0 : null)),
      trend: trendOf(countTraders(recent), countTraders(before)),
    };
  }).sort((a, b) => b.traders - a.traders || b.buyers - a.buyers || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return out;
}
