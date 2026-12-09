import type { Sql } from 'postgres';
import {
  WECHAT_ACTIVITY_DAYS_MAX,
  type WechatActivity,
  type WechatDaySummary,
  type WechatEvidence,
  type WechatGroupCoverage,
  type WechatHistoryDay,
  type WechatLineSentiment,
  type WechatPrice,
  type WechatRow,
  type WechatRowKind,
  type WechatSentiment,
  type WechatTraders,
} from '@recycle-erp/shared';

// The WeChat market report's reads, shared by Monitors ▸ WeChat
// (routes/wechatMarket.ts) and the MCP tools (mcp/tools/wechat.ts).

export const HISTORY_DAYS_MAX = 120;
export const EVIDENCE_LIMIT = 100;

type DayRow = {
  buy_qty: number | null; sell_qty: number | null; buy_qty_posts: number | null; sell_qty_posts: number | null;
  buy_only: number | null; sell_only: number | null; both_sides: number | null;
  new_buyers: number | null; new_sellers: number | null;
  date: string;
  window_start: Date;
  window_end: Date;
  degraded: boolean;
  partial: boolean;
  pushed_at: Date;
  summary: string | null;
  warnings: string[];
  messages: number;
  groups_total: number;
  groups_active: number;
  candidates: number;
  posts: number;
  buy_posts: number;
  sell_posts: number;
  buyers: number;
  sellers: number;
  point_count: number;
  stored_points: number;
};

const DAY_COLUMNS = (sql: Sql) => sql`
  to_char(d.report_date, 'YYYY-MM-DD') AS date, d.window_start, d.window_end, d.degraded, d.partial, d.pushed_at,
  d.summary, d.warnings, d.messages, d.groups_total, d.groups_active, d.candidates, d.posts,
  d.buy_posts, d.sell_posts, d.buyers, d.sellers, d.point_count, d.stored_points,
  d.buy_qty, d.sell_qty, d.buy_qty_posts, d.sell_qty_posts, d.buy_only, d.sell_only, d.both_sides,
  d.new_buyers, d.new_sellers
`;

function daySummary(d: DayRow): WechatDaySummary {
  // A memtrade that predates the partial flag pushes a Run now with the
  // scheduled end, which is still to come when the day lands.
  const early = d.window_end.getTime() > d.pushed_at.getTime();
  return {
    date: d.date,
    windowStart: d.window_start.toISOString(),
    windowEnd: d.window_end.toISOString(),
    degraded: d.degraded,
    pushedAt: d.pushed_at.toISOString(),
    totals: {
      messages: d.messages, groupsTotal: d.groups_total, groupsActive: d.groups_active,
      candidates: d.candidates, posts: d.posts, buyPosts: d.buy_posts, sellPosts: d.sell_posts,
      buyers: d.buyers, sellers: d.sellers,
      buyQty: d.buy_qty, sellQty: d.sell_qty, buyQtyPosts: d.buy_qty_posts, sellQtyPosts: d.sell_qty_posts,
      buyOnly: d.buy_only, sellOnly: d.sell_only, both: d.both_sides,
      newBuyers: d.new_buyers, newSellers: d.new_sellers,
    },
    pointCount: d.point_count,
    storedPoints: d.stored_points,
    partial: d.partial || early,
    readThrough: (early ? d.pushed_at : d.window_end).toISOString(),
  };
}

export async function listDays(sql: Sql, limit?: number): Promise<WechatDaySummary[]> {
  const rows = await sql<DayRow[]>`
    SELECT ${DAY_COLUMNS(sql)} FROM wechat_market_days d ORDER BY d.report_date DESC
     LIMIT ${limit ?? null}
  `;
  return rows.map(daySummary);
}

export async function readDaySummary(sql: Sql, date: string): Promise<WechatDaySummary | null> {
  const [row] = await sql<DayRow[]>`SELECT ${DAY_COLUMNS(sql)} FROM wechat_market_days d WHERE d.report_date = ${date}`;
  return row ? daySummary(row) : null;
}

export async function newestDate(sql: Sql): Promise<string | null> {
  const [r] = await sql<{ date: string | null }[]>`
    SELECT to_char(MAX(report_date), 'YYYY-MM-DD') AS date FROM wechat_market_days
  `;
  return r?.date ?? null;
}

type LineRow = {
  kind: WechatRowKind;
  row_key: string;
  brand: string | null;
  capacity_gb: number | null;
  speed: number | null;
  code: string | null;
  ddr: string | null;
  form_factor: 'server' | 'pc' | null;
  ranks: string[];
  part_numbers: string[];
  signal: string | null;
  buy_posts: number; buy_senders: number; buy_groups: number; buy_exposures: number; buy_qty: number;
  buy_prices: WechatPrice[];
  sell_posts: number; sell_senders: number; sell_groups: number; sell_exposures: number; sell_qty: number;
  sell_prices: WechatPrice[];
  sentiment: WechatLineSentiment | null;
  prev_buy: WechatPrice | null;
  prev_sell: WechatPrice | null;
  has_prev: boolean;
};

export type WechatDayRead = WechatDaySummary & {
  summary: string | null;
  warnings: string[];
  groups: WechatGroupCoverage[];
  prevDate: string | null;
  nextDate: string | null;
  traders: WechatTraders | null;
  sentiment: WechatSentiment | null;
};

/** One report day and its lines of one kind, busiest first; null when the day isn't stored. */
export async function readDay(
  sql: Sql, date: string, kind: WechatRowKind,
): Promise<{ day: WechatDayRead; rows: WechatRow[] } | null> {
  const [day] = await sql<(DayRow & {
    prev_date: string | null; next_date: string | null;
    traders: WechatTraders | null; sentiment: WechatSentiment | null;
  })[]>`
    SELECT ${DAY_COLUMNS(sql)}, d.traders, d.sentiment,
           (SELECT to_char(MAX(report_date), 'YYYY-MM-DD') FROM wechat_market_days WHERE report_date < d.report_date) AS prev_date,
           (SELECT to_char(MIN(report_date), 'YYYY-MM-DD') FROM wechat_market_days WHERE report_date > d.report_date) AS next_date
      FROM wechat_market_days d WHERE d.report_date = ${date}
  `;
  if (!day) return null;
  const [groups, lines] = await Promise.all([
    sql<{ id: string; name: string; messages: number; candidates: number; first_seen: Date | null }[]>`
      SELECT group_id AS id, name, messages, candidates, first_seen
        FROM wechat_market_groups WHERE report_date = ${date}
       ORDER BY messages DESC, name
    `,
    sql<LineRow[]>`
      SELECT r.*, p.buy_prices->0 AS prev_buy, p.sell_prices->0 AS prev_sell, (p.row_key IS NOT NULL) AS has_prev
        FROM wechat_market_rows r
        LEFT JOIN wechat_market_rows p
          ON p.report_date = ${day.prev_date}::date AND p.kind = r.kind AND p.row_key = r.row_key
       WHERE r.report_date = ${date} AND r.kind = ${kind}
       ORDER BY r.buy_senders + r.sell_senders DESC, r.row_key
    `,
  ]);
  return {
    day: {
      ...daySummary(day),
      summary: day.summary,
      warnings: day.warnings,
      groups: groups.map((g) => ({
        id: g.id, name: g.name, messages: g.messages, candidates: g.candidates,
        firstSeen: g.first_seen?.toISOString() ?? null,
      })),
      prevDate: day.prev_date,
      nextDate: day.next_date,
      traders: day.traders,
      sentiment: day.sentiment,
    },
    rows: lines.map((r) => ({
      kind: r.kind,
      key: r.row_key,
      brand: r.brand,
      capacityGb: r.capacity_gb,
      speed: r.speed,
      code: r.code,
      ddr: r.ddr,
      formFactor: r.form_factor,
      ranks: r.ranks,
      partNumbers: r.part_numbers,
      signal: r.signal,
      buy: {
        posts: r.buy_posts, senders: r.buy_senders, groups: r.buy_groups,
        exposures: r.buy_exposures, qty: r.buy_qty, prices: r.buy_prices,
      },
      sell: {
        posts: r.sell_posts, senders: r.sell_senders, groups: r.sell_groups,
        exposures: r.sell_exposures, qty: r.sell_qty, prices: r.sell_prices,
      },
      sentiment: r.sentiment,
      prev: r.has_prev ? { buy: r.prev_buy, sell: r.prev_sell } : null,
    })),
  };
}

/** The posts behind one line of one day, newest first. */
export async function readPoints(
  sql: Sql, date: string, kind: WechatRowKind, key: string, side: 'buy' | 'sell' | null, limit = EVIDENCE_LIMIT,
): Promise<WechatEvidence[]> {
  const rows = await sql<(Omit<WechatEvidence, 'firstAt' | 'lastAt' | 'price'> & {
    firstAt: Date; lastAt: Date; price: string | null;
  })[]>`
    SELECT p.post_key AS "postKey", p.item_index AS "itemIndex", p.sender_id AS "senderId",
           p.sender_name AS "senderName", p.first_at AS "firstAt", p.last_at AS "lastAt",
           p.messages, p.source, p.direction, p.brands, p.capacity_gb AS "capacityGb", p.speed,
           p.ddr, p.rank, p.form_factor AS "formFactor", p.part_codes AS "partCodes",
           p.date_code AS "dateCode", p.condition, p.price, p.price_approx AS "priceApprox",
           p.currency, p.tax, p.qty, p.location, p.raw_line AS "rawLine", p.mood, p.urgent,
           ARRAY(
             SELECT COALESCE(NULLIF(g.name, ''), gid)
               FROM unnest(p.group_ids) WITH ORDINALITY AS u(gid, ord)
               LEFT JOIN wechat_market_groups g ON g.report_date = p.report_date AND g.group_id = u.gid
              ORDER BY u.ord
           ) AS groups
      FROM wechat_market_points p
     WHERE p.report_date = ${date}
       AND ${`${kind}:${key}`} = ANY(p.row_keys)
       AND (${side}::text IS NULL OR p.direction = ${side})
     ORDER BY p.last_at DESC, p.post_key, p.item_index
     LIMIT ${Math.min(limit, EVIDENCE_LIMIT)}
  `;
  return rows.map((r) => ({
    ...r,
    firstAt: r.firstAt.toISOString(),
    lastAt: r.lastAt.toISOString(),
    price: r.price === null ? null : Number(r.price),
  }));
}

/** One line's headline prices and trader counts on each report day up to `until`. */
export async function readHistory(
  sql: Sql, kind: WechatRowKind, key: string, days: number, until: string | null,
): Promise<WechatHistoryDay[]> {
  const rows = await sql<{
    date: string; buy_senders: number | null; sell_senders: number | null;
    buy: WechatPrice | null; sell: WechatPrice | null;
  }[]>`
    SELECT to_char(d.report_date, 'YYYY-MM-DD') AS date, r.buy_senders, r.sell_senders,
           r.buy_prices->0 AS buy, r.sell_prices->0 AS sell
      FROM (
        SELECT report_date FROM wechat_market_days
         WHERE ${until}::date IS NULL OR report_date <= ${until}::date
         ORDER BY report_date DESC LIMIT ${Math.min(HISTORY_DAYS_MAX, days)}
      ) d
      LEFT JOIN wechat_market_rows r
        ON r.report_date = d.report_date AND r.kind = ${kind} AND r.row_key = ${key}
     ORDER BY d.report_date
  `;
  // A report day without the line is a day nobody quoted it: zero traders, no price.
  return rows.map((r) => ({
    date: r.date,
    buy: { senders: r.buy_senders ?? 0, price: r.buy },
    sell: { senders: r.sell_senders ?? 0, price: r.sell },
  }));
}

/**
 * The communication history behind the report days: each day's totals, each
 * group's messages per day, and the last day's trade posts by hour.
 */
export async function readActivity(sql: Sql, days: number, until: string | null): Promise<WechatActivity> {
  const dayRows = await sql<{
    date: string; window_start: Date; window_end: Date; messages: number; groups_active: number;
    groups_total: number; candidates: number; posts: number; buyers: number; sellers: number;
    buy_qty: number | null; sell_qty: number | null; score: number | null;
    degraded: boolean; warnings: string[];
  }[]>`
    SELECT * FROM (
      SELECT to_char(report_date, 'YYYY-MM-DD') AS date, window_start, window_end, messages,
             groups_active, groups_total, candidates, posts, buyers, sellers, buy_qty, sell_qty,
             (sentiment->>'score')::int AS score, degraded, warnings
        FROM wechat_market_days
       WHERE ${until}::date IS NULL OR report_date <= ${until}::date
       ORDER BY report_date DESC LIMIT ${Math.min(WECHAT_ACTIVITY_DAYS_MAX, days)}
    ) d ORDER BY date
  `;
  if (!dayRows.length) return { days: [], groups: [], hours: [] };
  const first = dayRows[0]!.date;
  const last = dayRows.at(-1)!;
  const [groupRows, hourRows] = await Promise.all([
    sql<{ date: string; id: string; name: string; messages: number; candidates: number }[]>`
      SELECT to_char(report_date, 'YYYY-MM-DD') AS date, group_id AS id, name, messages, candidates
        FROM wechat_market_groups
       WHERE report_date BETWEEN ${first}::date AND ${last.date}::date
    `,
    sql<{ h: number; n: number }[]>`
      SELECT FLOOR(EXTRACT(EPOCH FROM (first_at - ${last.window_start})) / 3600)::int AS h,
             COUNT(DISTINCT post_key)::int AS n
        FROM wechat_market_points
       WHERE report_date = ${last.date}
       GROUP BY 1
    `,
  ]);
  const col = new Map(dayRows.map((d, i) => [d.date, i]));
  const groups = new Map<string, { id: string; name: string; messages: (number | null)[]; candidates: (number | null)[] }>();
  for (const g of groupRows) {
    let row = groups.get(g.id);
    if (!row) {
      row = { id: g.id, name: g.name, messages: dayRows.map(() => null), candidates: dayRows.map(() => null) };
      groups.set(g.id, row);
    }
    const i = col.get(g.date)!;
    row.messages[i] = g.messages;
    row.candidates[i] = g.candidates;
    // The newest day's name wins: groups get renamed.
    if (g.name) row.name = g.name;
  }
  const span = Math.max(1, Math.round((last.window_end.getTime() - last.window_start.getTime()) / 3_600_000));
  const hours = hourRows.length ? Array.from({ length: span }, () => 0) : [];
  for (const r of hourRows) if (r.h >= 0 && r.h < span) hours[r.h]! += r.n;
  return {
    days: dayRows.map((d) => ({
      date: d.date, windowStart: d.window_start.toISOString(), messages: d.messages,
      groupsActive: d.groups_active, groupsTotal: d.groups_total, candidates: d.candidates, posts: d.posts,
      buyers: d.buyers, sellers: d.sellers, buyQty: d.buy_qty, sellQty: d.sell_qty, sentiment: d.score,
      degraded: d.degraded, warnings: d.warnings,
    })),
    groups: [...groups.values()].sort((a, b) => sum(b.messages) - sum(a.messages) || a.name.localeCompare(b.name)),
    hours,
  };
}

const sum = (xs: (number | null)[]) => xs.reduce<number>((t, x) => t + (x ?? 0), 0);
