// The Market page's eBay price: for each part, the lowest price among the Buy
// It Now listings put up on eBay US in the last 30 days whose title names the
// part number. It is an asking price on a listing still up, not a sale (eBay's
// sold-item data is a restricted API), and it is shown beside the team's
// prices, never fed into max buy.
//
// A loop works through the rows that were never checked or were checked
// longest ago, a batch at a time, so a day's runs stay well inside the Browse
// API's 5,000-call daily allowance. Part numbers that are empty or read as a
// note (ebayPartQuery) are marked skipped without a call.

import { ebayPartQuery, ebayTitleIsMultiUnit, ebayTitleMatches, type EbayPartSkip } from '@recycle-erp/shared';
import { getDb, type SqlLike } from '../db';
import { log } from '../lib/log';
import type { Env } from '../types';
import { browseKeys } from './appKeys';
import { EbayApiError, EbayClient, EbayRateLimitError, type BrowseItemSummary } from './client';
import { appTokenProvider, type FetchFn } from './oauth';

const elog = log.child({ module: 'ebay-prices' });

const RUN_INTERVAL_MS = 10 * 60 * 1000;
/** Rows looked at per run: 144 runs a day × 25 ≈ 3,600 rows, at most 2 calls each. */
const BATCH = 25;
/** A price older than this is looked up again. */
const RECHECK_HOURS = 24;
/** Only listings put up this recently count. */
const WINDOW_DAYS = 30;
/** The most one call returns: cheapest first, the top results are often accessories. */
const SEARCH_LIMIT = 200;
/** eBay's "For parts or not working". Cheapest-first would pick these nearly every time. */
const FOR_PARTS_CONDITION = '7000';

export type EbayPriceFind =
  | { found: true; price: number; url: string | null; title: string; listedAt: Date | null }
  | { found: false; skip: EbayPartSkip | 'no_match' };

function pickCheapest(items: BrowseItemSummary[], query: string, since: Date): BrowseItemSummary | null {
  const hits = items.filter((it) =>
    it.price?.currency === 'USD' &&
    Number(it.price.value) > 0 &&
    it.conditionId !== FOR_PARTS_CONDITION &&
    // eBay ignores a filter it can't read instead of refusing the search.
    !!it.itemCreationDate && Date.parse(it.itemCreationDate) >= since.getTime() &&
    ebayTitleMatches(it.title, query) &&
    // A listing for several units prices them together.
    !ebayTitleIsMultiUnit(it.title),
  );
  if (!hits.length) return null;
  // eBay sorts by price plus shipping; the column shows the price alone.
  return hits.reduce((a, b) => (Number(b.price!.value) < Number(a.price!.value) ? b : a));
}

/** Looks one part number up on eBay. */
export async function findEbayPrice(client: EbayClient, partNumber: string | null): Promise<EbayPriceFind> {
  const plan = ebayPartQuery(partNumber);
  if (!plan.ok) return { found: false, skip: plan.reason };
  const since = new Date(Date.now() - WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const sinceIso = since.toISOString().replace(/\.\d{3}Z$/, 'Z');
  for (const q of plan.queries) {
    const page = await client.searchItems({
      q,
      filter: `buyingOptions:{FIXED_PRICE},priceCurrency:USD,itemStartDate:[${sinceIso}..]`,
      sort: 'price',
      limit: SEARCH_LIMIT,
    });
    const item = pickCheapest(page.itemSummaries ?? [], q, since);
    if (item) {
      return {
        found: true,
        price: +Number(item.price!.value).toFixed(2),
        url: item.itemWebUrl ?? `https://www.ebay.com/itm/${encodeURIComponent(item.itemId)}`,
        title: item.title,
        listedAt: item.itemCreationDate ? new Date(item.itemCreationDate) : null,
      };
    }
  }
  return { found: false, skip: 'no_match' };
}

export async function saveEbayPrice(sql: SqlLike, id: string, r: EbayPriceFind): Promise<void> {
  if (r.found) {
    await sql`
      UPDATE ref_prices SET
        ebay_price = ${r.price}, ebay_item_url = ${r.url}, ebay_item_title = ${r.title},
        ebay_listed_at = ${r.listedAt}, ebay_checked_at = NOW(), ebay_skip = NULL
      WHERE id = ${id}`;
  } else {
    await sql`
      UPDATE ref_prices SET
        ebay_price = NULL, ebay_item_url = NULL, ebay_item_title = NULL,
        ebay_listed_at = NULL, ebay_checked_at = NOW(), ebay_skip = ${r.skip}
      WHERE id = ${id}`;
  }
}

/** A client for the Browse API, or null when no keyset is set. */
export async function browseClient(sql: SqlLike, env: Env, fetchFn?: FetchFn): Promise<EbayClient | null> {
  const keys = await browseKeys(sql, env);
  if (!keys) return null;
  return new EbayClient({
    cfg: keys.cfg,
    getAccessToken: appTokenProvider({ cfg: keys.cfg, fetch: fetchFn }),
    fetch: fetchFn,
  });
}

export interface EbayPriceRun {
  skipped?: 'no_keys';
  checked: number;
  priced: number;
  noMatch: number;
  notes: number;
  /** Rows whose search eBay refused; they keep their last price until the next check. */
  refused: number;
  stoppedBy?: string;
}

// eBay refusing this one search (a query it won't take), as opposed to
// refusing every call: rate limits, a bad or revoked keyset (401/403), or eBay
// being down (5xx, network). Only the latter stop the run.
function refusedThisQuery(err: unknown): err is EbayApiError {
  return err instanceof EbayApiError && !(err instanceof EbayRateLimitError)
    && err.status >= 400 && err.status < 500 && err.status !== 401 && err.status !== 403;
}

/**
 * One pass: claims the stalest rows (SKIP LOCKED, so two instances never take
 * the same ones) by stamping them checked and looks each up. A search eBay
 * refuses leaves that row checked and the run goes on. A failure of eBay as a
 * whole stops the run and puts back the stamp of every row it did not reach,
 * so they go first next time; the row it failed on keeps its stamp unless eBay
 * only asked to slow down, so a row that keeps failing can't hold up the rest.
 */
export async function refreshEbayPrices(
  env: Env,
  opts: { batch?: number; fetch?: FetchFn } = {},
): Promise<EbayPriceRun> {
  const sql = getDb(env);
  const run: EbayPriceRun = { checked: 0, priced: 0, noMatch: 0, notes: 0, refused: 0 };
  const client = await browseClient(sql, env, opts.fetch);
  if (!client) return { ...run, skipped: 'no_keys' };

  const claimed = await sql<{ id: string; part_number: string | null; prev: Date | null }[]>`
    UPDATE ref_prices rp SET ebay_checked_at = NOW()
    FROM (
      SELECT id, ebay_checked_at AS prev FROM ref_prices
      WHERE ebay_checked_at IS NULL
         OR ebay_checked_at < NOW() - ${RECHECK_HOURS} * INTERVAL '1 hour'
      ORDER BY ebay_checked_at NULLS FIRST, id
      LIMIT ${opts.batch ?? BATCH}
      FOR UPDATE SKIP LOCKED
    ) c
    WHERE rp.id = c.id
    RETURNING rp.id, rp.part_number, c.prev`;

  for (let i = 0; i < claimed.length; i++) {
    const row = claimed[i];
    let found: EbayPriceFind;
    try {
      found = await findEbayPrice(client, row.part_number);
    } catch (err) {
      if (refusedThisQuery(err)) {
        elog.warn('eBay refused a price search', { refPriceId: row.id, partNumber: row.part_number, error: err.message });
        run.checked++;
        run.refused++;
        continue;
      }
      run.stoppedBy = err instanceof EbayRateLimitError ? 'rate_limited' : err instanceof Error ? err.message : String(err);
      const rest = claimed.slice(err instanceof EbayRateLimitError ? i : i + 1);
      for (const r of rest) {
        await sql`UPDATE ref_prices SET ebay_checked_at = ${r.prev} WHERE id = ${r.id}`;
      }
      break;
    }
    await saveEbayPrice(sql, row.id, found);
    run.checked++;
    if (found.found) run.priced++;
    else if (found.skip === 'no_match') run.noMatch++;
    else run.notes++;
  }
  return run;
}

export function startEbayPriceLoop(env: Env): { stop: () => void } {
  if (!env.DATABASE_URL) return { stop: () => {} };
  let stopped = false;
  let running = false;
  const tick = async () => {
    if (stopped || running) return;
    running = true;
    try {
      const run = await refreshEbayPrices(env);
      if (run.skipped) return;
      if (run.stoppedBy) elog.warn('eBay price run stopped early', { ...run });
      else if (run.checked) elog.info('eBay price run', { ...run });
    } catch (err) {
      elog.warn('eBay price run failed', err instanceof Error ? err : { error: String(err) });
    } finally {
      running = false;
    }
  };
  const handle = setInterval(tick, RUN_INTERVAL_MS);
  handle.unref?.();
  return {
    stop: () => {
      stopped = true;
      clearInterval(handle);
    },
  };
}
