// WeChat market: the daily memory-module report memtrade builds from the
// team's WeChat trading groups and pushes to /api/wechat-market/push/*, and
// the shapes Monitors ▸ WeChat reads back. memtrade lives outside this repo,
// so the push half of this file is an HTTP contract: change it on both sides.

export const WECHAT_ROW_KINDS = ['quote', 'spec', 'code'] as const;
export type WechatRowKind = typeof WECHAT_ROW_KINDS[number];

export const isWechatRowKind = (v: unknown): v is WechatRowKind =>
  typeof v === 'string' && (WECHAT_ROW_KINDS as readonly string[]).includes(v);

export type WechatSide = 'buy' | 'sell';

// A currency and tax basis. Prices in different buckets are never compared:
// 16000 含税 and 15000 未税 can be the same deal.
export const WECHAT_PRICE_BUCKETS = ['RMB含税', 'RMB未税', 'RMB', 'USD'] as const;
export type WechatPriceBucket = typeof WECHAT_PRICE_BUCKETS[number];

// One bucket's quotes on one side of a line: each trader's latest price,
// outliers (2.5x off the median) already dropped.
export type WechatPrice = {
  bucket: WechatPriceBucket;
  n: number;
  min: number;
  median: number;
  max: number;
  approx: number;
  outliers: number;
};

export type WechatSideStats = {
  posts: number;
  senders: number;
  groups: number;
  exposures: number;
  qty: number;
  // Most quotes first, so [0] is the headline price.
  prices: WechatPrice[];
};

export type WechatTotals = {
  messages: number;
  groupsTotal: number;
  groupsActive: number;
  candidates: number;
  posts: number;
  buyPosts: number;
  sellPosts: number;
  buyers: number;
  sellers: number;
} & WechatFlow;

// The day's buy/sell breakdown (RS-599). Optional in a push, null when the
// memtrade that pushed the day predates it.
export type WechatFlow = {
  // Units asked for and offered: each trader's largest figure per line,
  // summed. Most posts give none, so this is a floor.
  buyQty: number | null;
  sellQty: number | null;
  // Posts that stated a quantity, which the figures above rest on.
  buyQtyPosts: number | null;
  sellQtyPosts: number | null;
  // Traders by the sides they posted: buyers = buyOnly + both.
  buyOnly: number | null;
  sellOnly: number | null;
  both: number | null;
  // Traders on that side not seen on it in the 30 report days before.
  newBuyers: number | null;
  newSellers: number | null;
};

export const WECHAT_FLOW_KEYS = [
  'buyQty', 'sellQty', 'buyQtyPosts', 'sellQtyPosts', 'buyOnly', 'sellOnly', 'both', 'newBuyers', 'newSellers',
] as const satisfies readonly (keyof WechatFlow)[];

// ── Sentiment ─────────────────────────────────────────────────────────────────

// A post's read of where prices are heading, whichever side it is on:
// bullish = 急收, 加价收, 缺货, 涨价, 惜售 (a recycling ad's standing 高价收 is not); bearish = 急出, 清仓, 甩货, 特价,
// 降价, 压价; neutral = a plain quote or ask.
export const WECHAT_MOODS = ['bullish', 'neutral', 'bearish'] as const;
export type WechatMood = typeof WECHAT_MOODS[number];

// Traders by mood, one vote each: their latest post's.
export type WechatMoodTally = { bullish: number; neutral: number; bearish: number };

// (bullish − bearish) / voters × 100, rounded; null under
// WECHAT_SENTIMENT_MIN_VOTERS voters.
export type WechatLineSentiment = WechatMoodTally & { score: number | null };

export type WechatSentiment = WechatLineSentiment & {
  // Posts flagged urgent (急, 今天要, 马上, 实单), either side.
  urgent: number;
  buy: WechatMoodTally;
  sell: WechatMoodTally;
};

export const WECHAT_SENTIMENT_MIN_VOTERS = 3;
// A score at or past ±this reads bullish / bearish; between, neutral.
export const WECHAT_SENTIMENT_LEAN = 20;

export function sentimentLean(score: number | null): WechatMood | null {
  if (score === null) return null;
  if (score >= WECHAT_SENTIMENT_LEAN) return 'bullish';
  if (score <= -WECHAT_SENTIMENT_LEAN) return 'bearish';
  return 'neutral';
}

// ── Traders ───────────────────────────────────────────────────────────────────

export type WechatTrader = {
  senderId: string;
  name: string;
  posts: number;
  // Distinct spec lines they posted on that side.
  lines: number;
  // Their largest figure per line, summed; 0 when they gave none.
  qty: number;
  groups: number;
  // They posted on the other side too.
  both: boolean;
  mood: WechatMood | null;
};

// The day's most active traders on each side, most posts first.
export type WechatTraders = { buy: WechatTrader[]; sell: WechatTrader[] };
export const WECHAT_TRADERS_MAX = 10;

export type WechatGroupCoverage = {
  id: string;
  name: string;
  messages: number;
  candidates: number;
  firstSeen: string | null;
};

export type WechatLine = {
  kind: WechatRowKind;
  key: string;
  brand: string | null;
  capacityGb: number | null;
  speed: number | null;
  code: string | null;
  ddr: string | null;
  formFactor: 'server' | 'pc' | null;
  ranks: string[];
  partNumbers: string[];
  // 紧缺 偏紧 均衡 偏松 过剩: memtrade's read of buy vs sell posts.
  signal: string | null;
  buy: WechatSideStats;
  sell: WechatSideStats;
  // Optional in a push; null when memtrade predates it or too few voted.
  sentiment: WechatLineSentiment | null;
};

// ── Push (memtrade → ERP) ─────────────────────────────────────────────────────

// PUT /api/wechat-market/push/days/:date replaces the day with this, and
// answers with the push's `pushId`.
export type WechatDayPush = {
  windowStart: string;
  windowEnd: string;
  degraded: boolean;
  summary: string | null;
  warnings: string[];
  totals: WechatTotals;
  groups: WechatGroupCoverage[];
  rows: WechatLine[];
  // How many points the batches that follow will carry.
  pointCount: number;
  // Optional in a push (RS-599).
  traders: WechatTraders | null;
  sentiment: WechatSentiment | null;
  // Optional in a push: the window was cut short at `windowEnd` because a
  // manager asked for the day so far (Run now). The scheduled run replaces it.
  partial?: boolean;
};

// POST /api/wechat-market/push/days/:date/points, in batches of
// `{ points: WechatPoint[], pushId? }`. A batch naming a pushId the day has
// since been replaced under is refused (409 day_replaced); one without is
// taken as the current push's.
export type WechatPoint = {
  postKey: string;
  itemIndex: number;
  senderId: string;
  senderName: string;
  groupIds: string[];
  firstAt: string;
  lastAt: string;
  messages: number;
  source: 'llm' | 'rules';
  direction: WechatSide;
  brands: string[];
  capacityGb: number | null;
  speed: number | null;
  ddr: string | null;
  rank: string | null;
  formFactor: 'server' | 'pc' | null;
  partCodes: string[];
  dateCode: string | null;
  condition: string | null;
  price: number | null;
  priceApprox: boolean;
  currency: 'RMB' | 'USD' | null;
  tax: string | null;
  qty: number | null;
  location: string | null;
  rawLine: string;
  // 'kind:key' of every line the item counted toward.
  rowKeys: string[];
  // The post's mood; optional in a push, null when unread.
  mood: WechatMood | null;
  urgent: boolean;
};

export const WECHAT_MAX_ROWS = 5000;
export const WECHAT_MAX_GROUPS = 500;
export const WECHAT_POINTS_BATCH = 500;

// ── Read (Monitors ▸ WeChat) ──────────────────────────────────────────────────

export type WechatDaySummary = {
  date: string;
  windowStart: string;
  windowEnd: string;
  degraded: boolean;
  pushedAt: string;
  totals: WechatTotals;
  pointCount: number;
  storedPoints: number;
  // The day so far, not its full window: memtrade said so, or its window ends
  // after it was pushed. The scheduled run replaces it with the whole day.
  partial: boolean;
  // Up to when a partial day reads: its window end, or the push time when
  // memtrade sent the scheduled end still to come.
  readThrough: string;
};

export type WechatDay = WechatDaySummary & {
  summary: string | null;
  warnings: string[];
  groups: WechatGroupCoverage[];
  // The report day before this one, which `prev` on each row compares with.
  prevDate: string | null;
  nextDate: string | null;
  // The day's latest re-run request, if a manager ever asked for one.
  rerun: WechatRerun | null;
  traders: WechatTraders | null;
  sentiment: WechatSentiment | null;
  // The warnings above a manager has acknowledged, matched by their text.
  warningAcks: WechatWarningAck[];
};

export type WechatWarningAck = {
  warning: string;
  // The manager's name; null once their account is gone.
  by: string | null;
  at: string;
};

// ── Re-run (the page asks, memtrade polls) ────────────────────────────────────

export type WechatRerunStatus = 'queued' | 'running' | 'done' | 'failed';

export type WechatRerun = {
  id: string;
  date: string;
  status: WechatRerunStatus;
  // A Run now: the day still in progress, read up to when memtrade took it.
  untilNow: boolean;
  requestedBy: string | null;
  requestedAt: string;
  claimedAt: string | null;
  finishedAt: string | null;
  // Done, but Claude was still unavailable and memtrade fell back to its rules.
  degraded: boolean;
  error: string | null;
  // When memtrade last asked for work, whatever the answer. A queued request
  // only moves once it asks again.
  pollSeenAt: string | null;
};

/** GET /api/wechat-market/days. `today` is the report day in progress, by the server's clock. */
export type WechatDaysAnswer = { days: WechatDaySummary[]; today: string };

/** POST /api/wechat-market/run-now. */
export type WechatRunNowAnswer = { today: string; rerun: WechatRerun };

// memtrade polls every minute; past this it has stopped asking.
export const WECHAT_POLL_LATE_MS = 5 * 60 * 1000;

// ── Settings (managers edit, memtrade fetches) ────────────────────────────────

export const WECHAT_PROMPT_MAX = 20_000;

// GET/PUT /api/wechat-market/settings. `value` null = memtrade's built-in
// prompt, which `default` carries as memtrade last reported it.
export type WechatPromptSetting = {
  value: string | null;
  default: string | null;
  updatedBy: string | null;
  updatedAt: string | null;
};
export type WechatSettings = { summaryPrompt: WechatPromptSetting };

// POST /api/wechat-market/push/settings: memtrade sends its built-in prompts
// as `{ defaults: { summaryPrompt } }` and gets back the one to use, null
// meaning its own.
export type WechatSettingsPulled = { summaryPrompt: string | null };

// POST /api/wechat-market/push/reruns/claim answers 204, or this. `untilNow`
// is set for the day still in progress (Run now): memtrade reads its window up
// to `until`, the claim time, and pushes it with `partial: true`.
export type WechatRerunClaim = { id: string; date: string; untilNow?: true; until?: string };

/** What memtrade reports once it has rerun a claimed day. */
export type WechatRerunFinish = { ok: boolean; degraded?: boolean; error?: string };

/** A claimed request nobody finished in this long is taken as dead. */
export const WECHAT_RERUN_STALE_MS = 2 * 60 * 60 * 1000;

export type WechatRow = WechatLine & {
  // The line's headline prices on prevDate; null when it had no row that day.
  prev: { buy: WechatPrice | null; sell: WechatPrice | null } | null;
};

export type WechatEvidence = Omit<WechatPoint, 'rowKeys' | 'groupIds'> & { groups: string[] };

// GET /api/wechat-market/activity: the communication history behind each
// report day, oldest first, up to `until`.
export type WechatActivityDay = {
  date: string;
  windowStart: string;
  messages: number;
  groupsActive: number;
  groupsTotal: number;
  candidates: number;
  posts: number;
  buyers: number;
  sellers: number;
  buyQty: number | null;
  sellQty: number | null;
  sentiment: number | null;
  degraded: boolean;
  warnings: string[];
};
export type WechatActivityGroup = {
  id: string;
  name: string;
  // Aligned with `days`; null where the group wasn't in that day's report.
  messages: (number | null)[];
  candidates: (number | null)[];
};
export type WechatActivity = {
  days: WechatActivityDay[];
  groups: WechatActivityGroup[];
  // Trade posts in `until`'s window by the hour they started, from the window's
  // first hour; empty when the day kept no posts.
  hours: number[];
};
export const WECHAT_ACTIVITY_DAYS_MAX = 90;

export type WechatHistoryDay = {
  date: string;
  buy: { senders: number; price: WechatPrice | null };
  sell: { senders: number; price: WechatPrice | null };
};

export const headlinePrice = (s: WechatSideStats): WechatPrice | null => s.prices[0] ?? null;

/** Day-over-day change of a headline price, as a fraction; null across buckets. */
export function priceChange(cur: WechatPrice | null, prev: WechatPrice | null): number | null {
  if (!cur || !prev || cur.bucket !== prev.bucket || prev.median === 0) return null;
  return (cur.median - prev.median) / prev.median;
}

/** What sellers ask over what buyers bid, in the first bucket both sides quote. */
export function priceSpread(row: Pick<WechatLine, 'buy' | 'sell'>): { value: number; bucket: WechatPriceBucket } | null {
  for (const b of row.buy.prices) {
    const s = row.sell.prices.find(p => p.bucket === b.bucket);
    if (s) return { value: s.median - b.median, bucket: b.bucket };
  }
  return null;
}

// ── Report days ───────────────────────────────────────────────────────────────

// A report day is one calendar day in China time (Asia/Shanghai, no DST),
// midnight to midnight: 2026-12-13 is Dec 12 16:00Z → Dec 13 16:00Z, the
// window memtrade has read since 2026-12-07. It has to match memtrade's
// `timezone`, or Run now asks for the day that just ended. Days stored before
// then keep the window they were pushed with: midnight to midnight ET, and
// 08:00 → 08:00 ET before v1.489.0. (memtrade names a day by the midnight
// its window ends; the ERP converts at its push routes.)
export const WECHAT_REPORT_TZ = 'Asia/Shanghai';
export const WECHAT_REPORT_HOUR = 0;

const reportParts = new Intl.DateTimeFormat('en-US', {
  timeZone: WECHAT_REPORT_TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
});

/** The report day whose window holds `now`: the China date of the last cut-off at or before it. */
export function currentReportDate(now: Date = new Date()): string {
  const p = Object.fromEntries(reportParts.formatToParts(now).map(x => [x.type, x.value]));
  const date = `${p.year}-${p.month}-${p.day}`;
  if (Number(p.hour) >= WECHAT_REPORT_HOUR) return date;
  return shiftDate(date, -1);
}

/** A YYYY-MM-DD date `days` days later (or earlier, when negative). */
export function shiftDate(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
