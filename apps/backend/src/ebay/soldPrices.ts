// The Market page's eBay sold price: for each part, the lowest price per unit
// among the eBay US sales of the last 30 days whose title names the part
// number, before shipping. A lot counts at its price divided by its units.
// Shown beside the team's prices; last price and max buy never read it.
//
// eBay's own sold-item API is closed to us, so the sales come from CompSniper
// (api.compsniper.com), which is sent the part number and nothing else. Its
// key is set on Settings ▸ eBay. One search is one request of a monthly
// quota, so how often a part is looked up follows from the plan.

import { hkdfSync } from 'node:crypto';
import {
  ebayPartQuery, ebayTitleIsDamaged, ebayTitleMatches, ebayTitleUnits, type EbayPartSkip,
} from '@recycle-erp/shared';
import { getDb, type SqlLike } from '../db';
import { log } from '../lib/log';
import { seal, unseal } from '../lib/sealed';
import type { Env } from '../types';

const slog = log.child({ module: 'sold-prices' });

const API = 'https://api.compsniper.com';
const TIMEOUT_MS = 60_000;
const DAY_MS = 86_400_000;
const RUN_INTERVAL_MS = 10 * 60 * 1000;
const BATCH = 25;
/** Only sales this recent count. */
export const SOLD_WINDOW_DAYS = 30;
/** A part is looked up this often at most; less often when the plan is small. */
const MIN_RECHECK_DAYS = 7;
/** The most one search returns. */
const PAGE_SIZE = 240;
/** A busy part's newest 240 sales can cover less than the window. */
const MAX_PAGES = 2;
/** eBay's "For parts or not working". */
const FOR_PARTS_CONDITION = 7000;
/** Failed searches in a row that mean the service is down. */
const MAX_FAILURES = 3;

export class SoldApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export type SoldItem = {
  itemId: string;
  title: string;
  soldPrice: string | null;
  soldCurrency: string | null;
  endedAt: string | null;
  condition: string | null;
  conditionId: number | null;
  bestOfferAccepted: boolean | null;
  acceptedOfferPrice?: string | null;
};

export type SoldUsage = { plan: string; quota: number; used: number; available: number; periodEnd: string | null };

async function call<T>(apiKey: string, path: string): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const body = (await res.json().catch(() => null)) as (T & { code?: string; error?: string }) | null;
  if (!res.ok || !body) {
    throw new SoldApiError(res.status, body?.code ?? '', body?.error ?? `CompSniper answered ${res.status}`);
  }
  return body;
}

/** The account's quota. Costs no search, so it also tests a key. */
export async function soldUsage(apiKey: string): Promise<SoldUsage> {
  const u = await call<{ plan: string; quota: number; used: number; totalAvailable: number; periodEnd: string | null }>(
    apiKey, '/v1/account/usage',
  );
  return { plan: u.plan, quota: u.quota, used: u.used, available: u.totalAvailable, periodEnd: u.periodEnd };
}

const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export type SoldFind =
  | { found: true; price: number; total: number; qty: number; soldAt: string; url: string; title: string }
  | { found: false; skip: EbayPartSkip | 'no_match' };

/** The sale with the lowest price per unit, or null when none can be used. */
export function pickLowestSale(items: SoldItem[], query: string, since: string): Extract<SoldFind, { found: true }> | null {
  let best: Extract<SoldFind, { found: true }> | null = null;
  for (const it of items) {
    // An accepted offer's listed price is not what the buyer paid.
    const total = Number(it.bestOfferAccepted ? it.acceptedOfferPrice : it.soldPrice);
    const soldAt = it.endedAt?.slice(0, 10) ?? '';
    if (!(total > 0) || it.soldCurrency !== 'USD' || soldAt < since) continue;
    if (it.conditionId === FOR_PARTS_CONDITION || ebayTitleIsDamaged(it.title)) continue;
    if (!ebayTitleMatches(it.title, query)) continue;
    const qty = ebayTitleUnits(it.title);
    if (qty === null) continue;
    const price = +(total / qty).toFixed(2);
    if (best && price >= best.price) continue;
    best = {
      found: true, price, total, qty, soldAt, title: it.title,
      url: `https://www.ebay.com/itm/${encodeURIComponent(it.itemId)}`,
    };
  }
  return best;
}

/** Looks one part number up. */
export async function findSoldPrice(apiKey: string, partNumber: string | null): Promise<SoldFind> {
  const plan = ebayPartQuery(partNumber);
  if (!plan.ok) return { found: false, skip: plan.reason };
  // The shortest form: it finds the titles that carry the revision as well,
  // and one search covers both.
  const query = plan.queries[plan.queries.length - 1];
  const since = isoDay(Date.now() - SOLD_WINDOW_DAYS * DAY_MS);
  const items: SoldItem[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const params = new URLSearchParams({
      keyword: query, count: String(PAGE_SIZE), page: String(page), sortOrder: 'endedRecently',
      soldAfter: since, bestOfferPrice: 'true',
      // Its own cleanup may answer with similar products; the title rules here don't.
      relevance: 'false',
    });
    const res = await call<{ items: SoldItem[]; hasNextPage: boolean }>(apiKey, `/v1/scrape?${params}`);
    items.push(...res.items);
    const oldest = res.items.reduce((m, it) => (it.endedAt && it.endedAt < m ? it.endedAt : m), '9999');
    // Newest first, so a page that reaches the window's first days is the last.
    if (!res.hasNextPage || !res.items.length || oldest.slice(0, 10) <= isoDay(Date.parse(since) + DAY_MS)) break;
  }
  return pickLowestSale(items, query, since) ?? { found: false, skip: 'no_match' };
}

async function saveSoldPrice(sql: SqlLike, id: string, r: SoldFind): Promise<void> {
  const s = r.found ? r : null;
  await sql`
    UPDATE ref_prices SET
      ebay_sold_price = ${s?.price ?? null}, ebay_sold_total = ${s?.total ?? null},
      ebay_sold_qty = ${s?.qty ?? null}, ebay_sold_at = ${s?.soldAt ?? null},
      ebay_sold_url = ${s?.url ?? null}, ebay_sold_title = ${s?.title ?? null},
      ebay_sold_checked_at = NOW(), ebay_sold_skip = ${r.found ? null : r.skip}
    WHERE id = ${id}`;
}

// ── The key ─────────────────────────────────────────────────────────────────

/** Derived from FB_POOL_KEY under its own label, as aiKeysKey is. */
export function soldPriceSealKey(env: Env): Buffer | null {
  const raw = env.FB_POOL_KEY?.trim();
  if (raw) return Buffer.from(hkdfSync('sha256', Buffer.from(raw, 'hex'), '', 'sold-price-keys', 32));
  if (env.NODE_ENV === 'production' || !env.JWT_SECRET) return null;
  return Buffer.from(hkdfSync('sha256', env.JWT_SECRET, '', 'sold-price-keys', 32));
}

/** The saved key, or null when there is none or it no longer opens. */
export async function soldPriceKey(sql: SqlLike, env: Env): Promise<string | null> {
  const key = soldPriceSealKey(env);
  const [row] = await sql<{ api_key_enc: string }[]>`SELECT api_key_enc FROM sold_price_keys WHERE id = 1`;
  // The prod→dev copy leaves '' here.
  if (!key || !row?.api_key_enc) return null;
  try {
    return unseal(row.api_key_enc, key);
  } catch {
    slog.warn('stored CompSniper key could not be unsealed');
    return null;
  }
}

export async function storeSoldPriceKey(sql: SqlLike, sealKey: Buffer, apiKey: string, userId: string): Promise<void> {
  await sql`
    INSERT INTO sold_price_keys (id, api_key_enc, updated_by, updated_at)
    VALUES (1, ${seal(apiKey, sealKey)}, ${userId}, NOW())
    ON CONFLICT (id) DO UPDATE SET
      api_key_enc = EXCLUDED.api_key_enc, updated_by = EXCLUDED.updated_by, updated_at = NOW()`;
}

// ── The refresh ─────────────────────────────────────────────────────────────

export interface SoldPriceRun {
  skipped?: 'no_key' | 'no_quota';
  checked: number;
  priced: number;
  noMatch: number;
  notes: number;
  failed: number;
  recheckDays?: number;
  stoppedBy?: string;
}

/**
 * One pass: claims the parts never looked up, the most recently priced first,
 * then those looked up longest ago (SKIP LOCKED, so two instances never take
 * the same ones). The quota sets how soon a part comes round again: a plan of
 * 10,000 searches covers 2,000 parts weekly, one of 2,000 monthly.
 */
export async function refreshSoldPrices(env: Env, opts: { batch?: number } = {}): Promise<SoldPriceRun> {
  const sql = getDb(env);
  const run: SoldPriceRun = { checked: 0, priced: 0, noMatch: 0, notes: 0, failed: 0 };
  const apiKey = await soldPriceKey(sql, env);
  if (!apiKey) return { ...run, skipped: 'no_key' };
  const usage = await soldUsage(apiKey);
  if (usage.available <= 0) return { ...run, skipped: 'no_quota' };

  const [{ parts }] = await sql<{ parts: number }[]>`
    SELECT COUNT(*)::int AS parts FROM ref_prices
    WHERE ebay_sold_skip IS NULL OR ebay_sold_skip = 'no_match'`;
  const recheckDays = Math.min(
    SOLD_WINDOW_DAYS,
    Math.max(MIN_RECHECK_DAYS, Math.ceil((parts * SOLD_WINDOW_DAYS) / Math.max(1, usage.quota))),
  );
  run.recheckDays = recheckDays;

  const claimed = await sql<{ id: string; part_number: string | null; prev: Date | null }[]>`
    WITH c AS (
      SELECT id, ebay_sold_checked_at AS prev, last_price_at FROM ref_prices
      WHERE ebay_sold_checked_at IS NULL
         OR ebay_sold_checked_at < NOW() - ${recheckDays} * INTERVAL '1 day'
      ORDER BY ebay_sold_checked_at NULLS FIRST, last_price_at DESC NULLS LAST, id
      LIMIT ${Math.min(opts.batch ?? BATCH, usage.available)}
      FOR UPDATE SKIP LOCKED
    ), u AS (
      UPDATE ref_prices rp SET ebay_sold_checked_at = NOW() FROM c WHERE rp.id = c.id
      RETURNING rp.id, rp.part_number, c.prev, c.last_price_at
    )
    SELECT id, part_number, prev FROM u ORDER BY prev NULLS FIRST, last_price_at DESC NULLS LAST, id`;

  let failures = 0;
  for (let i = 0; i < claimed.length; i++) {
    const row = claimed[i];
    let found: SoldFind;
    try {
      found = await findSoldPrice(apiKey, row.part_number);
      failures = 0;
    } catch (err) {
      const status = err instanceof SoldApiError ? err.status : 0;
      const message = err instanceof Error ? err.message : String(err);
      const accountWide = status === 401 || status === 402 || status === 403 || status === 429;
      if (!accountWide) {
        run.failed++;
        failures++;
        slog.warn('sold-price search failed', { refPriceId: row.id, partNumber: row.part_number, status, error: message });
        // Tried again in a day, behind the parts still waiting; its last price stays.
        await sql`
          UPDATE ref_prices SET ebay_sold_checked_at = NOW() - ${recheckDays - 1} * INTERVAL '1 day'
          WHERE id = ${row.id}`;
        if (failures < MAX_FAILURES) continue;
      }
      run.stoppedBy = (err instanceof SoldApiError && err.code) || message;
      for (const r of claimed.slice(accountWide ? i : i + 1)) {
        await sql`UPDATE ref_prices SET ebay_sold_checked_at = ${r.prev} WHERE id = ${r.id}`;
      }
      break;
    }
    await saveSoldPrice(sql, row.id, found);
    run.checked++;
    if (found.found) run.priced++;
    else if (found.skip === 'no_match') run.noMatch++;
    else run.notes++;
  }
  return run;
}

export function startSoldPriceLoop(env: Env): { stop: () => void } {
  if (!env.DATABASE_URL) return { stop: () => {} };
  let stopped = false;
  let running = false;
  const tick = async () => {
    if (stopped || running) return;
    running = true;
    try {
      const run = await refreshSoldPrices(env);
      if (run.stoppedBy) slog.warn('sold-price run stopped early', { ...run });
      else if (run.checked || run.failed) slog.info('sold-price run', { ...run });
    } catch (err) {
      slog.warn('sold-price run failed', err instanceof Error ? err : { error: String(err) });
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
