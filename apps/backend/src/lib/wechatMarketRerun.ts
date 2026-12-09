import type { Sql } from 'postgres';
import { WECHAT_RERUN_STALE_MS, type WechatRerun } from '@recycle-erp/shared';

// The WeChat report's re-run queue, shared by Monitors ▸ WeChat
// (routes/wechatMarket.ts) and the MCP tools (mcp/tools/wechat.ts). The ERP
// can't reach the Mac, so a request waits in wechat_market_reruns until
// memtrade's poller claims it, and the day comes back through the push.

const STALE_ERROR = 'memtrade did not report back within 2 hours';
const staleCutoff = () => new Date(Date.now() - WECHAT_RERUN_STALE_MS);

type RerunRow = {
  id: string;
  date: string;
  status: WechatRerun['status'];
  until_now: boolean;
  requested_by: string | null;
  requested_at: Date;
  claimed_at: Date | null;
  finished_at: Date | null;
  degraded: boolean;
  error: string | null;
  poll_seen_at: Date | null;
};

const RERUN_COLUMNS = (sql: Sql) => sql`
  r.id, to_char(r.report_date, 'YYYY-MM-DD') AS date, r.status, r.until_now, u.name AS requested_by,
  r.requested_at, r.claimed_at, r.finished_at, r.degraded, r.error,
  (SELECT seen_at FROM wechat_market_heartbeats WHERE kind = 'rerun_poll') AS poll_seen_at
`;

const rerunOut = (r: RerunRow): WechatRerun => ({
  id: r.id,
  date: r.date,
  status: r.status,
  untilNow: r.until_now,
  requestedBy: r.requested_by,
  requestedAt: r.requested_at.toISOString(),
  claimedAt: r.claimed_at?.toISOString() ?? null,
  finishedAt: r.finished_at?.toISOString() ?? null,
  degraded: r.degraded,
  error: r.error,
  pollSeenAt: r.poll_seen_at?.toISOString() ?? null,
});

// A claim memtrade never finished (the Mac slept, the process was killed)
// would hold the day's one open slot for good; past the cutoff it has failed.
export async function expireStale(sql: Sql) {
  await sql`
    UPDATE wechat_market_reruns
       SET status = 'failed', finished_at = NOW(), error = ${STALE_ERROR}
     WHERE status = 'running' AND claimed_at < ${staleCutoff()}
  `;
}

export async function latestRerun(sql: Sql, date: string): Promise<WechatRerun | null> {
  const [r] = await sql<RerunRow[]>`
    SELECT ${RERUN_COLUMNS(sql)}
      FROM wechat_market_reruns r LEFT JOIN users u ON u.id = r.requested_by
     WHERE r.report_date = ${date}
     ORDER BY r.requested_at DESC LIMIT 1
  `;
  if (!r) return null;
  // Read-only here: the next request or claim writes the expiry down.
  if (r.status === 'running' && r.claimed_at && r.claimed_at < staleCutoff()) {
    return rerunOut({ ...r, status: 'failed', error: STALE_ERROR });
  }
  return rerunOut(r);
}

/** Queues a re-run of `date`, or joins the one already open, and answers the day's latest. */
export async function queueRerun(
  sql: Sql, date: string, userId: string | null, untilNow: boolean,
): Promise<WechatRerun | null> {
  await expireStale(sql);
  // A second click while one is open joins it.
  await sql`
    INSERT INTO wechat_market_reruns (report_date, requested_by, until_now)
    VALUES (${date}, ${userId}, ${untilNow})
    ON CONFLICT (report_date) WHERE status IN ('queued', 'running') DO NOTHING
  `;
  return latestRerun(sql, date);
}
