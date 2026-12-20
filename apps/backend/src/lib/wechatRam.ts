import type { Sql } from 'postgres';
import { WECHAT_RAM_RULES, newestQuotes, readRamQuotes, type WechatPoint } from '@recycle-erp/shared';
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
      log.error('wechat ram day build failed', { date, error: e });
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
