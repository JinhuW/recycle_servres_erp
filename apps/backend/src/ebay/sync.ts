// Pulls the connected account's eBay orders and turns the ones that belong to
// the desk's listings into Detected sales for the operator to confirm. It
// never confirms anything and never raises a sell order: that stays a
// person's call (routes/ebay.ts → confirmSaleTx).
//
// One run is one transaction under an advisory lock, so the interval and a
// manager's "Sync now" (or a second instance) never run side by side: the
// orders are read, the sales written and the cursor advanced together, and a
// failed run leaves the cursor where it was for a clean retry. Each order line
// is written in its own savepoint, so one that can't be recorded is skipped
// and reported instead of failing the run for all the others.
//
// The run also repairs two things only eBay can answer: a listing still to
// post that has an order (its publish reached eBay unrecorded) is marked
// Listed, and a listing put back to Listed by an undone sale is ended when
// eBay no longer sells it (recheckReleased).

import type postgres from 'postgres';
import { getDb, type SqlLike } from '../db';
import { log } from '../lib/log';
import { notifyManagers } from '../lib/notify';
import { ebayRemainingSql } from '../lib/sellCommitment';
import { endListingTx, markListedTx } from '../services/ebayListings';
import type { Env } from '../types';
import { ebayConfigured } from './config';
import { allowSlowEbayTx, ebayFailure, isUnavailable, openEbay, type EbayContext } from './connection';
import { matchOrders, type ListingLookup, type SaleCandidate } from './match';
import type { FetchFn } from './oauth';
import { ebayItemUrl, ebayStillSells, withdrawTx } from './publish';

const ebayLog = log.child({ module: 'ebay-sync' });

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const SYNC_INTERVAL_MS = 10 * MINUTE_MS;
// eBay stamps lastModifiedDate on its side; an order modified just before a
// run can surface in the API a little later, so each run re-reads this much
// behind its cursor. The unique (order, line item) key makes the re-read free.
const OVERLAP_MS = 60 * MINUTE_MS;
// How far back the first run after connecting looks.
const FIRST_RUN_LOOKBACK_MS = 30 * DAY_MS;
// A listing that sold out or ended this recently can still receive an order
// (bought just before it came down), so the sync still matches against it.
const RECENT_LISTING_MS = 60 * DAY_MS;
const MAX_FLAGS = 50;
// A line that couldn't be recorded is retried for this long (the cursor is
// held back for it) before the sync gives up on it.
const SKIP_RETRY_MS = 7 * DAY_MS;
const MAX_SKIPPED = 20;
const MAX_RECHECKS = 20;
// An hour of failed runs is no longer a blip: managers are told once.
const FAILED_RUNS_TO_NOTIFY = 6;
export const EBAY_SYNC_LOCK = 'ebay-sync';

/** A sale already confirmed whose eBay order was cancelled since: a manager decides what to undo. */
export type SyncFlag = {
  saleId: string; listingId: string; ebayOrderId: string; sellOrderId: string | null;
  reason: 'cancelled_after_confirm'; seenAt: string;
};

/** An order line the run could not record; the rest of the run stood. */
export type SyncSkip = { ebayOrderId: string; ebayLineItemId: string; listingId: string; error: string };

export type EbaySyncResult = {
  skipped?: 'busy' | 'not_connected' | 'not_configured' | 'reconnect_needed';
  from?: string;
  to?: string;
  ordersSeen: number;
  matched: number;
  newSales: number;
  updatedSales: number;
  linkedManual: number;
  dismissed: number;
  /** Listings still to post that had an order, so were marked Listed. */
  recoveredListings: number;
  /** Listings Listed again by an undone sale that eBay no longer sells, so were ended. */
  endedReleased: number;
  flags: SyncFlag[];
  /** Named so it can't be read as `skipped`, which is why a whole run didn't happen. */
  skipped_lines: SyncSkip[];
};

const empty = (skipped?: EbaySyncResult['skipped']): EbaySyncResult => ({
  ...(skipped ? { skipped } : {}),
  ordersSeen: 0, matched: 0, newSales: 0, updatedSales: 0, linkedManual: 0, dismissed: 0,
  recoveredListings: 0, endedReleased: 0, flags: [], skipped_lines: [],
});

async function listingLookup(tx: SqlLike, now: Date): Promise<ListingLookup> {
  const rows = await tx<{ id: string; ebay_sku: string; ebay_item_id: string | null }[]>`
    SELECT id, ebay_sku, ebay_item_id FROM ebay_listings
    -- A listing still to post is matched too: the SKU is the ERP's own, so an
    -- order for it means a publish reached eBay without being saved.
    WHERE status IN ('Queued', 'Listed')
       OR (status IN ('Sold', 'Ended')
           AND COALESCE(sold_out_at, ended_at) > ${new Date(now.getTime() - RECENT_LISTING_MS)})
  `;
  return {
    bySku: new Map(rows.map((r) => [r.ebay_sku, r.id])),
    byItemId: new Map(rows.filter((r) => r.ebay_item_id).map((r) => [r.ebay_item_id!, r.id])),
  };
}

async function event(
  tx: SqlLike, listingId: string, kind: 'sale_detected' | 'sale_dismissed', note: string | null,
  detail: Record<string, unknown>,
): Promise<void> {
  await tx`
    INSERT INTO ebay_listing_events (listing_id, kind, note, detail, actor_id)
    VALUES (${listingId}, ${kind}, ${note}, ${tx.json({ ...detail, via: 'sync' } as never)}, NULL)
  `;
}

/**
 * eBay's cancellation of an order line, recorded on its sale whatever the
 * sale's status: a Detected one is dismissed, a Confirmed one is flagged for a
 * manager, and every one keeps the record, which restore refuses. A sale
 * recorded by hand with this order # and not yet linked takes the line item
 * here, as it would from an active read.
 */
async function applyCancellation(
  tx: SqlLike, c: SaleCandidate, existing: { id: string; status: string; sell_order_id: string | null } | undefined,
  out: EbaySyncResult, now: Date,
): Promise<void> {
  let sale = existing;
  if (!sale) {
    [sale] = await tx<{ id: string; status: string; sell_order_id: string | null }[]>`
      SELECT id, status, sell_order_id FROM ebay_sales
      WHERE listing_id = ${c.listingId} AND ebay_order_id = ${c.ebayOrderId} AND ebay_line_item_id IS NULL
      ORDER BY (status = 'Dismissed'), created_at LIMIT 1 FOR UPDATE
    `;
    if (!sale) return;
    await tx`UPDATE ebay_sales SET ebay_line_item_id = ${c.ebayLineItemId} WHERE id = ${sale.id}`;
    out.linkedManual++;
  }
  await tx`UPDATE ebay_sales SET ebay_cancelled_at = ${now} WHERE id = ${sale.id} AND ebay_cancelled_at IS NULL`;
  if (sale.status === 'Detected') {
    await tx`UPDATE ebay_sales SET status = 'Dismissed' WHERE id = ${sale.id}`;
    await event(tx, c.listingId, 'sale_dismissed', 'cancelled on eBay',
      { saleId: sale.id, qty: c.qty, ebayOrderId: c.ebayOrderId });
    out.dismissed++;
  } else if (sale.status === 'Confirmed') {
    out.flags.push({
      saleId: sale.id, listingId: c.listingId, ebayOrderId: c.ebayOrderId,
      sellOrderId: sale.sell_order_id, reason: 'cancelled_after_confirm', seenAt: now.toISOString(),
    });
  }
}

// Writes one candidate. The caller holds its listing's lock, the order
// confirmSaleTx takes them in (listing, then sale).
async function applyCandidate(tx: SqlLike, c: SaleCandidate, out: EbaySyncResult, now: Date): Promise<void> {
  const [existing] = await tx<{ id: string; status: string; sell_order_id: string | null }[]>`
    SELECT id, status, sell_order_id FROM ebay_sales
    WHERE ebay_order_id = ${c.ebayOrderId} AND ebay_line_item_id = ${c.ebayLineItemId}
    FOR UPDATE
  `;
  if (c.cancelled) {
    await applyCancellation(tx, c, existing, out, now);
    return;
  }
  if (existing) {
    if (existing.status !== 'Detected') return;
    // Fees often appear only once the buyer has paid.
    const updated = await tx`
      UPDATE ebay_sales SET qty = ${c.qty}, unit_price = ${c.unitPrice}, fees = ${c.fees}, buyer = ${c.buyer || null}
      WHERE id = ${existing.id}
        AND (qty, unit_price, fees, buyer)
            IS DISTINCT FROM (${c.qty}::int, ${c.unitPrice}::numeric, ${c.fees}::numeric, ${c.buyer || null}::text)
    `;
    out.updatedSales += updated.count;
    return;
  }
  // The operator may have marked this sale by hand with its order number
  // before the sync saw it: that row is the sale, so it takes the line item
  // rather than a second, Detected copy being raised.
  const [manual] = await tx<{ id: string }[]>`
    SELECT id FROM ebay_sales
    WHERE listing_id = ${c.listingId} AND ebay_order_id = ${c.ebayOrderId}
      AND ebay_line_item_id IS NULL AND status <> 'Dismissed'
    ORDER BY created_at LIMIT 1 FOR UPDATE
  `;
  if (manual) {
    await tx`UPDATE ebay_sales SET ebay_line_item_id = ${c.ebayLineItemId} WHERE id = ${manual.id}`;
    out.linkedManual++;
    return;
  }
  const [inserted] = await tx<{ id: string }[]>`
    INSERT INTO ebay_sales (listing_id, qty, unit_price, fees, ebay_order_id, ebay_line_item_id, buyer, sold_at, status)
    VALUES (${c.listingId}, ${c.qty}, ${c.unitPrice}, ${c.fees}, ${c.ebayOrderId}, ${c.ebayLineItemId},
            ${c.buyer || null}, ${c.soldAt}, 'Detected')
    ON CONFLICT (ebay_order_id, ebay_line_item_id) WHERE ebay_line_item_id IS NOT NULL DO NOTHING
    RETURNING id
  `;
  if (!inserted) return;
  await event(tx, c.listingId, 'sale_detected', null, {
    saleId: inserted.id, qty: c.qty, unitPrice: c.unitPrice, ebayOrderId: c.ebayOrderId,
  });
  out.newSales++;
}

/**
 * Flags from earlier runs whose sale is still Confirmed stay on the card
 * until a manager deals with it (closing the sell order dismisses the sale).
 */
async function carriedFlags(tx: SqlLike, previous: unknown): Promise<SyncFlag[]> {
  const prev = (previous as { flags?: SyncFlag[] } | null)?.flags ?? [];
  if (!prev.length) return [];
  const still = await tx<{ id: string }[]>`
    SELECT id FROM ebay_sales WHERE id = ANY(${prev.map((f) => f.saleId)}::uuid[]) AND status = 'Confirmed'
  `;
  const ids = new Set(still.map((r) => r.id));
  return prev.filter((f) => ids.has(f.saleId));
}

/**
 * A listing still to post that eBay has an order for is live: a publish
 * reached eBay and the ERP never recorded it. It is marked Listed with what
 * eBay says of its offer, or failing that the item # on the order.
 */
async function recoverQueued(tx: SqlLike, ctx: EbayContext, c: SaleCandidate, sku: string): Promise<void> {
  const offer = (await ctx.client.getOffers(sku)).find((o) => o.status === 'PUBLISHED');
  const itemId = offer?.listing?.listingId ?? c.ebayItemId;
  await markListedTx(tx, c.listingId, null, {
    itemId, url: ebayItemUrl(ctx, itemId), offerId: offer?.offerId, recovered: true,
  });
  ebayLog.warn('a listing still to post had an eBay order: marked Live', { listingId: c.listingId, itemId });
}

/**
 * Listings Listed again after selling out (ebay_recheck): ask eBay whether
 * each is still for sale. One that isn't is taken down if need be and ended,
 * which hands its units back to the lot. One with a sale waiting, or with an
 * order line this run couldn't record, is left for the next run: ending it
 * would return a unit a buyer has. So is one eBay refuses a request about,
 * without holding up the others. Returns how many it ended.
 */
async function recheckReleased(
  tx: postgres.TransactionSql, ctx: EbayContext, unrecorded: ReadonlySet<string>,
): Promise<number> {
  const flagged = await tx<{ id: string }[]>`
    SELECT id FROM ebay_listings WHERE ebay_recheck AND status = 'Listed' ORDER BY id LIMIT ${MAX_RECHECKS}
  `;
  let ended = 0;
  for (const { id } of flagged) {
    if (unrecorded.has(id)) continue;
    try {
      if (await tx.savepoint((sp) => recheckOne(sp, ctx, id))) ended++;
    } catch (e) {
      if (ebayFailure(e)?.status !== 422) throw e;
      ebayLog.warn('recheck of a released listing was refused by eBay', {
        listingId: id, error: e instanceof Error ? e.message : String(e),
      });
    }
  }
  return ended;
}

/** One listing of recheckReleased; true when it was ended. */
async function recheckOne(tx: SqlLike, ctx: EbayContext, id: string): Promise<boolean> {
  const [l] = await tx<{
    status: string; inventory_id: string | null; remaining: number; detected: number;
    ebay_sku: string; ebay_offer_id: string | null; ebay_recheck: boolean;
  }[]>`
    SELECT el.status, el.inventory_id, ${ebayRemainingSql(tx, tx`el`)} AS remaining,
           el.ebay_sku, el.ebay_offer_id, el.ebay_recheck,
           (SELECT COUNT(*)::int FROM ebay_sales d WHERE d.listing_id = el.id AND d.status = 'Detected') AS detected
    FROM ebay_listings el WHERE el.id = ${id} FOR UPDATE
  `;
  if (!l || !l.ebay_recheck || l.status !== 'Listed' || l.ebay_offer_id === null || l.detected > 0) return false;
  const offer = (await ctx.client.getOffers(l.ebay_sku)).find((o) => o.offerId === l.ebay_offer_id);
  // No such offer on this account: it can't be told apart from another
  // account's listing, so a person decides (the flag stays).
  if (!offer) return false;
  if (ebayStillSells(offer)) {
    await tx`UPDATE ebay_listings SET ebay_recheck = FALSE WHERE id = ${id}`;
    return false;
  }
  // Out of stock or inactive is still a listing on eBay: it comes down, so
  // nothing can restock it behind the ERP's back. One that ended, by the
  // seller or by eBay, has nothing left to withdraw.
  const listingStatus = offer.listing?.listingStatus;
  if (offer.status === 'PUBLISHED' && listingStatus !== 'ENDED' && listingStatus !== 'EBAY_ENDED') {
    await withdrawTx(tx, ctx, { ebay_sku: l.ebay_sku, ebay_offer_id: l.ebay_offer_id });
  }
  await endListingTx(tx, id, null, {
    from: 'Listed', inventoryId: l.inventory_id, remaining: l.remaining, reason: 'other',
    note: 'no longer for sale on eBay after a sale was undone — send the units to eBay again to relist',
    detail: { via: 'sync', ebayListingStatus: offer.listing?.listingStatus ?? offer.status },
  });
  return true;
}

export type SyncOptions = { fetch?: FetchFn; now?: () => Date };

/** One sync run. Skips (without error) when another run holds the lock or nothing is connected. */
export async function syncEbayOrders(env: Env, opts: SyncOptions = {}): Promise<EbaySyncResult> {
  if (!ebayConfigured(env)) return empty('not_configured');
  const sql = getDb(env);
  const now = (opts.now ?? (() => new Date()))();
  try {
    return await sql.begin(async (tx) => {
      const [{ ok }] = await tx<{ ok: boolean }[]>`
        SELECT pg_try_advisory_xact_lock(hashtextextended(${EBAY_SYNC_LOCK}, 0)) AS ok
      `;
      if (!ok) return empty('busy');
      const ctx = await openEbay(env, tx, opts.fetch);
      if (isUnavailable(ctx)) {
        if (ctx.reason !== 'token_unreadable') return empty('not_connected');
        // Not a failed run: there is nothing to retry until someone reconnects.
        await tx`
          UPDATE ebay_connection SET last_sync_at = ${now}, last_error = ${ctx.error}, updated_at = NOW() WHERE id = 1
        `;
        return empty('reconnect_needed');
      }
      await allowSlowEbayTx(tx);

      const out = empty();
      const base = ctx.conn.sync_cursor ?? new Date(now.getTime() - FIRST_RUN_LOOKBACK_MS);
      const from = new Date(base.getTime() - OVERLAP_MS);
      out.from = from.toISOString();
      out.to = now.toISOString();

      const orders = [];
      for await (const o of ctx.client.iterateOrdersSince(from)) orders.push(o);
      out.ordersSeen = orders.length;
      const candidates = matchOrders(orders, await listingLookup(tx, now), now)
        .sort((a, b) => a.listingId.localeCompare(b.listingId)
          || a.ebayOrderId.localeCompare(b.ebayOrderId) || a.ebayLineItemId.localeCompare(b.ebayLineItemId));
      out.matched = candidates.length;

      let locked: string | null = null;
      // The locked listing's SKU while it is still to post, else null.
      let queuedSku: string | null = null;
      const unrecorded = new Set<string>();
      for (const c of candidates) {
        if (c.listingId !== locked) {
          const [l] = await tx<{ status: string; ebay_sku: string }[]>`
            SELECT status, ebay_sku FROM ebay_listings WHERE id = ${c.listingId} FOR UPDATE
          `;
          locked = c.listingId;
          queuedSku = l?.status === 'Queued' ? l.ebay_sku : null;
        }
        // Counted on a copy: a line that fails after bumping a counter must
        // not leave the bump behind.
        const tally = { ...out, flags: [...out.flags] };
        const sku = queuedSku;
        try {
          // Its own savepoint: one line eBay sent malformed fails alone.
          await tx.savepoint(async (sp) => {
            if (sku !== null) {
              await recoverQueued(sp, ctx, c, sku);
              tally.recoveredListings++;
            }
            await applyCandidate(sp, c, tally, now);
          });
          Object.assign(out, tally);
          queuedSku = null;
        } catch (e) {
          // eBay down, rate-limited or signed out fails the run, to be retried
          // whole; eBay refusing this one request is about this line alone.
          const failure = ebayFailure(e);
          if (failure && failure.status !== 422) throw e;
          const error = (failure?.body.error ?? (e instanceof Error ? e.message : String(e))).slice(0, 300);
          ebayLog.error('eBay order line could not be recorded', {
            ebayOrderId: c.ebayOrderId, ebayLineItemId: c.ebayLineItemId, listingId: c.listingId, error,
          });
          unrecorded.add(c.listingId);
          if (out.skipped_lines.length < MAX_SKIPPED) {
            out.skipped_lines.push({ ebayOrderId: c.ebayOrderId, ebayLineItemId: c.ebayLineItemId, listingId: c.listingId, error });
          }
        }
      }

      try {
        out.endedReleased = await tx.savepoint((sp) => recheckReleased(sp, ctx, unrecorded));
      } catch (e) {
        // An eBay hiccup here must not cost the orders just recorded; the
        // flagged listings stay held and are asked about again next run.
        if (!ebayFailure(e)) throw e;
        ebayLog.warn('recheck of released listings failed', { error: e instanceof Error ? e.message : String(e) });
      }

      const seen = new Set(out.flags.map((f) => f.saleId));
      out.flags = [...out.flags, ...(await carriedFlags(tx, ctx.conn.last_result)).filter((f) => !seen.has(f.saleId))]
        .slice(0, MAX_FLAGS);
      // With a line skipped the cursor stays (never more than a week back),
      // so the next run reads that order again.
      const cursor = unrecorded.size
        ? new Date(Math.max(base.getTime(), now.getTime() - SKIP_RETRY_MS))
        : now;
      await tx`
        UPDATE ebay_connection
           SET sync_cursor = ${cursor}, last_sync_at = ${now}, last_error = NULL,
               last_result = ${tx.json(out as never)}, updated_at = NOW()
         WHERE id = 1
      `;
      return out;
    });
  } catch (e) {
    // The run rolled back; the cursor stays and the card shows eBay's words.
    const message = ebayFailure(e)?.body.error ?? (e instanceof Error ? e.message : String(e));
    await sql`
      UPDATE ebay_connection SET last_sync_at = ${now}, last_error = ${message}, updated_at = NOW() WHERE id = 1
    `.catch(() => undefined);
    throw e;
  }
}

export function reportEbaySync(result: EbaySyncResult): void {
  if (result.skipped) return;
  const { flags, skipped_lines: skippedLines, ...counts } = result;
  ebayLog.info('sync pass', { ...counts, flags: flags.length, skippedLines: skippedLines.length });
  // Carried flags were reported when first seen.
  const fresh = flags.filter((f) => f.seenAt === result.to);
  if (fresh.length) ebayLog.warn('confirmed eBay sales cancelled on eBay', { saleIds: fresh.map((f) => f.saleId) });
}

/**
 * Counts a failed run of the loop. An hour of them in a row tells the
 * managers, once: the count only passes the threshold on one run, and a good
 * run starts it over.
 */
export async function noteSyncFailure(env: Env, error: string, state: { failedRuns: number }): Promise<void> {
  if (++state.failedRuns !== FAILED_RUNS_TO_NOTIFY) return;
  ebayLog.error('eBay order sync has failed for an hour', { error });
  await notifyManagers(getDb(env), {
    kind: 'ebay_sync_failing', tone: 'warn', icon: 'alert',
    title: 'eBay order sync has been failing for an hour',
    body: `${error.slice(0, 300)} — see Settings ▸ eBay.`,
  }).catch(() => undefined);
}

/** Every 10 minutes while eBay is configured; a run with no connection is a no-op. */
export function startEbaySyncLoop(env: Env): { stop: () => void } {
  if (!ebayConfigured(env)) return { stop: () => {} };
  let stopped = false;
  const failures = { failedRuns: 0 };
  const tick = async () => {
    if (stopped) return;
    try {
      reportEbaySync(await syncEbayOrders(env));
      failures.failedRuns = 0;
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      ebayLog.warn('sync pass failed', { error });
      await noteSyncFailure(env, error, failures);
    }
  };
  void tick();
  const handle = setInterval(tick, SYNC_INTERVAL_MS);
  handle.unref?.();
  return {
    stop: () => {
      stopped = true;
      clearInterval(handle);
    },
  };
}
