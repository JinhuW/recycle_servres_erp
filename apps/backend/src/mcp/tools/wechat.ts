import type { Sql } from 'postgres';
import {
  WECHAT_ACTIVITY_DAYS_MAX,
  WECHAT_POLL_LATE_MS,
  WECHAT_ROW_KINDS,
  currentReportDate,
  headlinePrice,
  isWechatRowKind,
  priceChange,
  priceSpread,
  type WechatPrice,
  type WechatRerun,
  type WechatRow,
  type WechatRowKind,
} from '@recycle-erp/shared';
import { isReportDate } from '../../lib/wechatMarket';
import {
  EVIDENCE_LIMIT, HISTORY_DAYS_MAX, listDays, newestDate, readActivity, readDay, readDaySummary, readHistory,
  readPoints,
} from '../../lib/wechatMarketRead';
import { latestRerun, queueRerun } from '../../lib/wechatMarketRerun';

// The WeChat market report (Monitors ▸ WeChat) for Claude and ChatGPT. Manager
// only: the posts carry traders' names and phone numbers, and
// restrictScopesToRole keeps wechat:read from anyone else's grant. Read only
// but for the refresh, which is the page's Run now / Re-run button and rides
// on wechat:read for that reason: it asks memtrade to read the groups again
// sooner than its schedule, and the day memtrade pushes back replaces the
// stored one. The consent page's wechat:read text says so.

const READ_ONLY = { readOnlyHint: true, openWorldHint: false } as const;
const REFRESH = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

const BACKGROUND =
  'Source: memtrade reads the team\'s Chinese WeChat memory-module (RAM) trading groups and builds one report per ' +
  'day. A report day is one calendar day in China time (Asia/Shanghai), midnight to midnight (2026-12-13 = Dec 12 ' +
  '16:00Z → Dec 13 16:00Z; each day\'s windowStart/windowEnd is authoritative, as days before 2026-12-07 ran ' +
  'midnight to midnight ET, and before 2026-11-29 08:00 → 08:00 ET), so today\'s date is the day in progress. A day ' +
  'marked partial was read only up to readThrough (a manager\'s Run now) and is replaced by the full day after ' +
  'memtrade\'s run just past midnight China time. Never compare a partial day\'s counts with another day\'s. Buy posts (收货) are bids, sell posts (出货) are asks. ' +
  'Prices are in buckets: RMB含税 (RMB incl. VAT), RMB未税 (RMB excl. VAT), RMB (basis not given), USD. Never compare ' +
  'or subtract prices across buckets. A median is over each trader\'s latest price, outliers dropped. signal is ' +
  'memtrade\'s supply read from buy vs sell posts: 紧缺 short, 偏紧 tight, 均衡 balanced, 偏松 loose, 过剩 glut. ' +
  'Sentiment score is (bullish − bearish) / voters × 100, from −100 to 100; null under 3 voters. ' +
  'Line kinds: quote = brand & code (三星 64G 5600 DM0), spec = capacity & speed (64G 5600), code = part code (32G DM0).';

const KIND_PROP = {
  type: 'string', enum: [...WECHAT_ROW_KINDS], default: 'quote',
  description: 'line family: quote (brand & code, default), spec (capacity & speed) or code (part code)',
};
const DATE_PROP = { type: 'string', description: 'report day YYYY-MM-DD; defaults to the newest stored day' };

function kindArg(v: unknown): WechatRowKind {
  if (v === undefined) return 'quote';
  if (!isWechatRowKind(v)) throw new Error('invalid_kind: expected quote, spec or code');
  return v;
}

function intArg(v: unknown, dflt: number, min: number, max: number, name: string): number {
  if (v === undefined) return dflt;
  if (typeof v !== 'number' || !Number.isInteger(v)) throw new Error(`invalid_${name}: expected a whole number`);
  return Math.min(max, Math.max(min, v));
}

function strArg(v: unknown, name: string): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string') throw new Error(`invalid_${name}: expected a string`);
  return v.trim() || null;
}

function dateArg(v: unknown, name = 'date'): string | null {
  const s = strArg(v, name);
  if (s !== null && !isReportDate(s)) throw new Error(`invalid_${name}: expected YYYY-MM-DD`);
  return s;
}

async function dayOrNewest(sql: Sql, v: unknown): Promise<string> {
  const date = dateArg(v) ?? await newestDate(sql);
  if (!date) throw new Error('no_reports: memtrade has not pushed any WeChat report yet');
  return date;
}

const quote = (p: WechatPrice | null) =>
  p && { bucket: p.bucket, median: p.median, min: p.min, max: p.max, traders: p.n };

const pct = (x: number | null) => (x === null ? null : Math.round(x * 1000) / 10);

// One board line, flattened to what a model reads: headline bid and ask, their
// move against the report day before (percent, same bucket only), the spread.
function lineOut(r: WechatRow) {
  const bid = headlinePrice(r.buy);
  const ask = headlinePrice(r.sell);
  const spread = priceSpread(r);
  return {
    kind: r.kind, key: r.key, brand: r.brand, ddr: r.ddr, capacityGb: r.capacityGb, speed: r.speed,
    code: r.code, formFactor: r.formFactor, ranks: r.ranks, partNumbers: r.partNumbers, signal: r.signal,
    buyers: r.buy.senders, sellers: r.sell.senders, buyPosts: r.buy.posts, sellPosts: r.sell.posts,
    buyQty: r.buy.qty, sellQty: r.sell.qty,
    bid: quote(bid), ask: quote(ask),
    bidChangePct: pct(priceChange(bid, r.prev?.buy ?? null)),
    askChangePct: pct(priceChange(ask, r.prev?.sell ?? null)),
    spread,
    newLine: r.prev === null,
    sentimentScore: r.sentiment?.score ?? null,
  };
}

type LineFilter = {
  q: string | null; brand: string | null; ddr: string | null; capacityGb: number | null;
  speed: number | null; formFactor: string | null; pricedOnly: boolean;
};

function matches(r: WechatRow, f: LineFilter): boolean {
  if (f.brand && !(r.brand ?? '').toLowerCase().includes(f.brand.toLowerCase())) return false;
  if (f.ddr && (r.ddr ?? '').toLowerCase() !== f.ddr.toLowerCase()) return false;
  if (f.capacityGb !== null && r.capacityGb !== f.capacityGb) return false;
  if (f.speed !== null && r.speed !== f.speed) return false;
  if (f.formFactor && r.formFactor !== f.formFactor) return false;
  if (f.pricedOnly && !r.buy.prices.length && !r.sell.prices.length) return false;
  if (f.q) {
    const hay = [r.key, r.brand, r.code, r.ddr, ...r.partNumbers, ...r.ranks].join(' ').toLowerCase();
    if (!f.q.toLowerCase().split(/\s+/).every(t => hay.includes(t))) return false;
  }
  return true;
}

async function dayWithRows(sql: Sql, args: any) {
  const date = await dayOrNewest(sql, args.date);
  const read = await readDay(sql, date, kindArg(args.kind));
  if (!read) throw new Error(`not_found: no report for ${date}; call wechat_list_report_days for the stored days`);
  return read;
}

const PARTIAL_NOTE =
  'Partial day: it covers windowStart → readThrough only. Its counts (traders, posts, units, messages, ' +
  'mostWanted/mostOffered ranks) are lower than a full day for that reason alone; do not compare them with ' +
  'prevDate or call the difference a change. Median prices and bidChangePct/askChangePct are comparable, ' +
  'on fewer posts.';

function dayHeader(d: Awaited<ReturnType<typeof dayWithRows>>['day']) {
  return {
    date: d.date, windowStart: d.windowStart, windowEnd: d.windowEnd, readThrough: d.readThrough,
    partial: d.partial, degraded: d.degraded, prevDate: d.prevDate, nextDate: d.nextDate,
    ...(d.partial ? { note: PARTIAL_NOTE } : {}),
  };
}

export const WECHAT_TOOL_DEFS = [
  {
    name: 'wechat_list_report_days',
    description:
      'Read-only. List the stored WeChat market report days, newest first, with each day\'s window, whether it is ' +
      'partial or degraded (Claude was unavailable and memtrade parsed posts with its rules), and its totals: ' +
      'messages, trade posts, buy/sell posts, buyers, sellers, units asked for and offered (buyQty/sellQty, a floor: ' +
      'most posts give no quantity), and new buyers/sellers. Start here to see which dates exist. ' + BACKGROUND +
      ' Requires the wechat:read scope.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 365, default: 30, description: 'days to return (default 30)' },
      },
      additionalProperties: false,
    },
    annotations: { title: 'List WeChat report days', ...READ_ONLY },
  },
  {
    name: 'wechat_get_market_day',
    description:
      'Read-only. One WeChat market report day: Claude\'s market notes (summary, Chinese markdown), memtrade\'s ' +
      'warnings, totals, market sentiment, the most active buyers and sellers, the busiest groups, and the price ' +
      'board lines matching the filters, busiest first (most buyers + sellers). Each line has the headline bid and ' +
      'ask (median, range, trader count, bucket), bidChangePct/askChangePct against the previous report day in the ' +
      'same bucket, the spread (ask − bid in one bucket), buyers, sellers, quantities, the supply signal and its ' +
      'sentiment score. ' + BACKGROUND + ' Requires the wechat:read scope.',
    inputSchema: {
      type: 'object',
      properties: {
        date: DATE_PROP,
        kind: KIND_PROP,
        q: { type: 'string', description: 'space-separated terms, all must match key, brand, code, DDR, ranks or part numbers (e.g. "ddr5 64g")' },
        brand: { type: 'string', description: 'brand substring, e.g. 三星 (Samsung), 海力士 (SK hynix), 镁光 (Micron)' },
        ddr: { type: 'string', description: 'DDR generation, e.g. DDR4 or DDR5' },
        capacityGb: { type: 'integer', description: 'module capacity in GB' },
        speed: { type: 'integer', description: 'speed in MT/s, e.g. 4800, 5600' },
        formFactor: { type: 'string', enum: ['server', 'pc'] },
        pricedOnly: { type: 'boolean', default: false, description: 'only lines with at least one price' },
        limit: { type: 'integer', minimum: 1, maximum: 300, default: 50, description: 'max lines (default 50)' },
      },
      additionalProperties: false,
    },
    annotations: { title: 'Get WeChat market day', ...READ_ONLY },
  },
  {
    name: 'wechat_market_movers',
    description:
      'Read-only. What moved on one report day: the lines whose headline bid or ask median rose or fell most against ' +
      'the previous report day (same price bucket only, at least minTraders quoting on that side), the most wanted ' +
      'lines (most buyers), the most offered (most sellers), and the tightest-supply lines. Use it to answer ' +
      '"what changed today" before drilling in with wechat_get_line_history. ' + BACKGROUND +
      ' Requires the wechat:read scope.',
    inputSchema: {
      type: 'object',
      properties: {
        date: DATE_PROP,
        kind: KIND_PROP,
        minTraders: { type: 'integer', minimum: 1, maximum: 20, default: 2, description: 'traders quoting that side, today, for a move to count (default 2)' },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 10, description: 'lines per list (default 10)' },
      },
      additionalProperties: false,
    },
    annotations: { title: 'WeChat market movers', ...READ_ONLY },
  },
  {
    name: 'wechat_get_line_history',
    description:
      'Read-only. One price-board line over the last N report days, oldest first: each day\'s headline bid and ask ' +
      '(bucket, median, range, trader count) and how many buyers and sellers quoted it. A day with zero traders and ' +
      'no price is a report day nobody posted the line. Take kind and key exactly as wechat_get_market_day returns ' +
      'them. ' + BACKGROUND + ' Requires the wechat:read scope.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: KIND_PROP,
        key: { type: 'string', description: 'the line key, exactly as returned (e.g. "三星 64G 5600 DM0")' },
        days: { type: 'integer', minimum: 2, maximum: HISTORY_DAYS_MAX, default: 30, description: 'report days (default 30)' },
        until: { type: 'string', description: 'last report day YYYY-MM-DD; defaults to the newest' },
      },
      required: ['key'],
      additionalProperties: false,
    },
    annotations: { title: 'Get WeChat line history', ...READ_ONLY },
  },
  {
    name: 'wechat_get_line_posts',
    description:
      'Read-only. The raw trade posts behind one line on one report day, newest first (up to 100): trader name and ' +
      'WeChat id, buy or sell, price, currency and tax basis, quantity, condition, location, the raw Chinese line, ' +
      'its groups, mood (bullish/neutral/bearish) and whether it was flagged urgent. Use for evidence and to see who ' +
      'is quoting. ' + BACKGROUND + ' Requires the wechat:read scope.',
    inputSchema: {
      type: 'object',
      properties: {
        date: DATE_PROP,
        kind: KIND_PROP,
        key: { type: 'string', description: 'the line key, exactly as returned' },
        side: { type: 'string', enum: ['buy', 'sell'], description: 'only bids (buy) or asks (sell)' },
        limit: { type: 'integer', minimum: 1, maximum: EVIDENCE_LIMIT, default: 30, description: 'max posts (default 30)' },
      },
      required: ['key'],
      additionalProperties: false,
    },
    annotations: { title: 'Get WeChat line posts', ...READ_ONLY },
  },
  {
    name: 'wechat_get_activity',
    description:
      'Read-only. How busy the WeChat groups were over the last N report days, oldest first: each day\'s messages, ' +
      'active groups, trade posts, buyers, sellers, units, sentiment score and warnings; the busiest groups\' ' +
      'messages per day (null = not in that day\'s report); and the last day\'s trade posts by hour from its window ' +
      'start. Use it to tell a quiet market from a gap in the data. ' + BACKGROUND +
      ' Requires the wechat:read scope.',
    inputSchema: {
      type: 'object',
      properties: {
        days: { type: 'integer', minimum: 2, maximum: WECHAT_ACTIVITY_DAYS_MAX, default: 14, description: 'report days (default 14)' },
        until: { type: 'string', description: 'last report day YYYY-MM-DD; defaults to the newest' },
        groups: { type: 'integer', minimum: 0, maximum: 100, default: 15, description: 'busiest groups to include (default 15)' },
      },
      additionalProperties: false,
    },
    annotations: { title: 'Get WeChat group activity', ...READ_ONLY },
  },
  {
    name: 'wechat_refresh_day',
    description:
      'Ask memtrade to read the WeChat groups again now instead of waiting for its scheduled run just past midnight ' +
      'China time: the same as the Run now / Re-run button on Monitors ▸ WeChat. With no date (or today\'s) it re-reads the ' +
      'day in progress up to the minute memtrade picks the request up, and the day is stored as partial. With a past ' +
      'date it rebuilds that stored day in full. It changes nothing else, and asking again while one is queued or ' +
      'running joins it. memtrade runs on the office Mac and polls for requests about once a minute, then needs a ' +
      'few minutes to read and push; call wechat_get_refresh_status until status is done or failed, then read the ' +
      'day with the other wechat_ tools. ' + BACKGROUND + ' Requires the wechat:read scope.',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'report day YYYY-MM-DD; defaults to today, the day in progress' },
      },
      additionalProperties: false,
    },
    annotations: { title: 'Refresh WeChat report', ...REFRESH },
  },
  {
    name: 'wechat_get_refresh_status',
    description:
      'Read-only. The latest refresh asked for one report day (wechat_refresh_day, or the page\'s Run now / Re-run): ' +
      'queued (memtrade has not picked it up), running, done or failed (with the error), when memtrade last polled, ' +
      'and the stored day\'s readThrough and pushedAt, so you can tell whether the data you read is fresh. ' +
      BACKGROUND + ' Requires the wechat:read scope.',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'report day YYYY-MM-DD; defaults to today, the day in progress' },
      },
      additionalProperties: false,
    },
    annotations: { title: 'WeChat refresh status', ...READ_ONLY },
  },
];

export async function callListReportDays(sql: Sql, args: any) {
  const days = await listDays(sql, intArg(args.limit, 30, 1, 365, 'limit'));
  return {
    days: days.map((d) => ({
      date: d.date, windowStart: d.windowStart, windowEnd: d.windowEnd, readThrough: d.readThrough,
      partial: d.partial, degraded: d.degraded, pushedAt: d.pushedAt, totals: d.totals,
    })),
  };
}

export async function callGetMarketDay(sql: Sql, args: any) {
  const { day, rows } = await dayWithRows(sql, args);
  const filter: LineFilter = {
    q: strArg(args.q, 'q'), brand: strArg(args.brand, 'brand'), ddr: strArg(args.ddr, 'ddr'),
    capacityGb: args.capacityGb === undefined ? null : intArg(args.capacityGb, 0, 0, 1_000_000, 'capacityGb'),
    speed: args.speed === undefined ? null : intArg(args.speed, 0, 0, 1_000_000, 'speed'),
    formFactor: strArg(args.formFactor, 'formFactor'),
    pricedOnly: args.pricedOnly === true,
  };
  const limit = intArg(args.limit, 50, 1, 300, 'limit');
  const hits = rows.filter(r => matches(r, filter));
  return {
    ...dayHeader(day),
    kind: kindArg(args.kind),
    summary: day.summary,
    warnings: day.warnings,
    totals: day.totals,
    sentiment: day.sentiment,
    traders: day.traders,
    groupsActive: day.totals.groupsActive,
    busiestGroups: day.groups.slice(0, 10).map(g => ({ name: g.name || g.id, messages: g.messages, tradePosts: g.candidates })),
    linesTotal: rows.length,
    linesMatched: hits.length,
    lines: hits.slice(0, limit).map(lineOut),
  };
}

export async function callMarketMovers(sql: Sql, args: any) {
  const { day, rows } = await dayWithRows(sql, args);
  const minTraders = intArg(args.minTraders, 2, 1, 20, 'minTraders');
  const limit = intArg(args.limit, 10, 1, 50, 'limit');
  const moves = rows.flatMap((r) => {
    const out: { line: string; side: 'bid' | 'ask'; changePct: number; bucket: string; median: number; prevMedian: number; traders: number }[] = [];
    for (const [side, cur, prev] of [
      ['bid', headlinePrice(r.buy), r.prev?.buy ?? null],
      ['ask', headlinePrice(r.sell), r.prev?.sell ?? null],
    ] as const) {
      const ch = priceChange(cur, prev);
      if (ch === null || ch === 0 || !cur || !prev || cur.n < minTraders) continue;
      out.push({ line: r.key, side, changePct: pct(ch)!, bucket: cur.bucket, median: cur.median, prevMedian: prev.median, traders: cur.n });
    }
    return out;
  });
  const by = (f: (r: WechatRow) => number) => [...rows].sort((a, b) => f(b) - f(a)).filter(r => f(r) > 0).slice(0, limit).map(lineOut);
  const SHORT = new Set(['紧缺', '偏紧']);
  return {
    ...dayHeader(day),
    kind: kindArg(args.kind),
    risers: moves.filter(m => m.changePct > 0).sort((a, b) => b.changePct - a.changePct).slice(0, limit),
    fallers: moves.filter(m => m.changePct < 0).sort((a, b) => a.changePct - b.changePct).slice(0, limit),
    mostWanted: by(r => r.buy.senders),
    mostOffered: by(r => r.sell.senders),
    tightSupply: rows.filter(r => r.signal && SHORT.has(r.signal)).slice(0, limit).map(lineOut),
  };
}

export async function callLineHistory(sql: Sql, args: any) {
  const key = strArg(args.key, 'key');
  if (!key) throw new Error('invalid_key: key is required');
  const kind = kindArg(args.kind);
  const history = await readHistory(sql, kind, key, intArg(args.days, 30, 2, HISTORY_DAYS_MAX, 'days'), dateArg(args.until, 'until'));
  return {
    kind, key,
    history: history.map(h => ({
      date: h.date, buyers: h.buy.senders, sellers: h.sell.senders, bid: quote(h.buy.price), ask: quote(h.sell.price),
    })),
  };
}

export async function callLinePosts(sql: Sql, args: any) {
  const key = strArg(args.key, 'key');
  if (!key) throw new Error('invalid_key: key is required');
  const side = args.side === undefined ? null : args.side;
  if (side !== null && side !== 'buy' && side !== 'sell') throw new Error('invalid_side: expected buy or sell');
  const date = await dayOrNewest(sql, args.date);
  const kind = kindArg(args.kind);
  const points = await readPoints(sql, date, kind, key, side, intArg(args.limit, 30, 1, EVIDENCE_LIMIT, 'limit'));
  return {
    date, kind, key,
    posts: points.map(p => ({
      trader: p.senderName || p.senderId, senderId: p.senderId, side: p.direction, price: p.price,
      priceApprox: p.priceApprox, currency: p.currency, tax: p.tax, qty: p.qty, condition: p.condition,
      location: p.location, dateCode: p.dateCode, rawLine: p.rawLine, groups: p.groups,
      firstAt: p.firstAt, lastAt: p.lastAt, copies: p.messages, mood: p.mood, urgent: p.urgent,
    })),
  };
}

export async function callActivity(sql: Sql, args: any) {
  const a = await readActivity(sql, intArg(args.days, 14, 2, WECHAT_ACTIVITY_DAYS_MAX, 'days'), dateArg(args.until, 'until'));
  return {
    days: a.days,
    groupDates: a.days.map(d => d.date),
    groups: a.groups.slice(0, intArg(args.groups, 15, 0, 100, 'groups')).map(g => ({ name: g.name || g.id, messages: g.messages })),
    lastDayPostsByHour: a.hours,
  };
}

// What a model needs to decide whether to wait: a queue memtrade isn't
// reading looks the same as one it is about to take, but for the heartbeat.
function refreshOut(rerun: WechatRerun | null, now = Date.now()) {
  if (!rerun) return { refresh: null };
  const pollerLate = !rerun.pollSeenAt || now - Date.parse(rerun.pollSeenAt) > WECHAT_POLL_LATE_MS;
  const note =
    rerun.status === 'queued' && pollerLate
      ? 'memtrade has not polled for requests in over 5 minutes (the office Mac may be asleep or memtrade stopped); ' +
        `the request stays queued until it does (wechat_get_refresh_status, date ${rerun.date}).`
      : rerun.status === 'queued' || rerun.status === 'running'
        // The date, not "today": a refresh asked just before midnight is
        // still running when today has moved on.
        ? `In progress: check again in a minute or two with wechat_get_refresh_status, date ${rerun.date}.`
        : rerun.status === 'done'
          ? `Done: read ${rerun.date} with wechat_get_market_day.`
          : 'Failed: memtrade reported the error above; the stored day is unchanged.';
  return {
    refresh: {
      id: rerun.id, date: rerun.date, status: rerun.status, untilNow: rerun.untilNow, requestedBy: rerun.requestedBy,
      requestedAt: rerun.requestedAt, claimedAt: rerun.claimedAt, finishedAt: rerun.finishedAt,
      degraded: rerun.degraded, error: rerun.error,
    },
    memtradeLastPolledAt: rerun.pollSeenAt,
    note,
  };
}

async function storedDay(sql: Sql, date: string) {
  const d = await readDaySummary(sql, date);
  return d && { readThrough: d.readThrough, partial: d.partial, degraded: d.degraded, pushedAt: d.pushedAt };
}

export async function callRefreshDay(sql: Sql, args: any, userId: string | null) {
  const today = currentReportDate();
  const date = dateArg(args.date) ?? today;
  const untilNow = date === today;
  if (date > today) throw new Error(`invalid_date: ${date} has not started; today is ${today}`);
  const stored = await storedDay(sql, date);
  if (!stored && !untilNow) {
    throw new Error(`not_found: no report for ${date}; call wechat_list_report_days for the stored days`);
  }
  return { today, date, stored, ...refreshOut(await queueRerun(sql, date, userId, untilNow)) };
}

export async function callRefreshStatus(sql: Sql, args: any) {
  const today = currentReportDate();
  const date = dateArg(args.date) ?? today;
  const [rerun, stored] = await Promise.all([latestRerun(sql, date), storedDay(sql, date)]);
  return { today, date, stored, ...refreshOut(rerun) };
}
