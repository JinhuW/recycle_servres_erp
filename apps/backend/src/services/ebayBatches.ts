import type { SqlLike } from '../db';
import { nextHumanId } from '../lib/id-seq';
import { notify } from '../lib/notify';
import type { User } from '../types';
import { checkLotsFreeTx, endListingTx } from './ebayListings';

// eBay batches: a manager hands a set of lots to one eBay worker, who checks
// them line by line. Each line is an Offered listing until then, holding its
// units; an accepted one becomes a Queued listing on the worker's desk, a
// rejected one ends and hands its units back to the lot. This file is the one
// place batch and line statuses move.

export type BatchStatus = 'Pending' | 'Confirmed' | 'Rejected' | 'Cancelled';
export const BATCH_STATUSES: readonly BatchStatus[] = ['Pending', 'Confirmed', 'Rejected', 'Cancelled'];

export class BatchRefusal extends Error {
  constructor(readonly status: 400 | 403 | 404 | 409, message: string) {
    super(message);
    this.name = 'BatchRefusal';
  }
}

export type BatchLineInput = {
  inventoryId: string; qty: number; listPrice: number; spec: string | null; title: string | null;
};

async function listingEvent(
  tx: SqlLike, listingId: string, actorId: string, kind: 'created' | 'accepted',
  f: { from?: string; to: string; note?: string | null; detail: Record<string, unknown> },
): Promise<void> {
  await tx`
    INSERT INTO ebay_listing_events (listing_id, kind, from_status, to_status, note, detail, actor_id)
    VALUES (${listingId}, ${kind}, ${f.from ?? null}, ${f.to}, ${f.note ?? null}, ${tx.json(f.detail as never)}, ${actorId})
  `;
}

/** Someone who works the eBay desk as the operator does: who a batch can go to. */
async function eligibleAssignee(tx: SqlLike, id: string): Promise<{ id: string; name: string } | null> {
  const [row] = await tx<{ id: string; name: string }[]>`
    SELECT id, name FROM users
    WHERE id = ${id} AND COALESCE(active, TRUE)
      AND (role = 'ebay' OR (role = 'purchaser' AND ebay_access))
  `;
  return row ?? null;
}

export async function createBatchTx(
  tx: SqlLike,
  f: { actor: User; assigneeId: string; note: string | null; condition: string | null; lines: BatchLineInput[] },
): Promise<{ id: string; listingIds: string[] }> {
  const assignee = await eligibleAssignee(tx, f.assigneeId);
  if (!assignee) throw new BatchRefusal(400, 'a batch goes to an active member who works the eBay desk');
  const wanted = new Map<string, number>();
  for (const l of f.lines) wanted.set(l.inventoryId, (wanted.get(l.inventoryId) ?? 0) + l.qty);
  await checkLotsFreeTx(tx, wanted);

  const id = await nextHumanId(tx, 'EBB', 'EBB');
  await tx`
    INSERT INTO ebay_batches (id, assignee_id, created_by, note)
    VALUES (${id}, ${assignee.id}, ${f.actor.id}, ${f.note})
  `;
  const listingIds: string[] = [];
  for (const l of f.lines) {
    const lid = await nextHumanId(tx, 'EB', 'EB');
    await tx`
      INSERT INTO ebay_listings
        (id, inventory_id, qty, list_price, title, spec, condition, notes, created_by, status, batch_id, assignee_id)
      VALUES (${lid}, ${l.inventoryId}, ${l.qty}, ${l.listPrice}, ${l.title}, ${l.spec}, ${f.condition}, ${f.note},
              ${f.actor.id}, 'Offered', ${id}, ${assignee.id})
    `;
    await listingEvent(tx, lid, f.actor.id, 'created', {
      to: 'Offered', note: f.note,
      detail: { batchId: id, assignee: assignee.id, inventoryId: l.inventoryId, qty: l.qty, listPrice: l.listPrice, spec: l.spec },
    });
    await tx`
      INSERT INTO inventory_events (order_line_id, actor_id, kind, detail)
      VALUES (${l.inventoryId}, ${f.actor.id}, 'ebay_listed', ${tx.json({ listing: lid, qty: l.qty, batch: id })})
    `;
    listingIds.push(lid);
  }
  const units = f.lines.reduce((n, l) => n + l.qty, 0);
  await notify(tx, {
    userId: assignee.id, kind: 'ebay_batch', icon: 'tag',
    title: `${f.actor.name} sent you eBay batch ${id}`,
    body: `${f.lines.length} item${f.lines.length === 1 ? '' : 's'}, ${units} unit${units === 1 ? '' : 's'} — check them and confirm on the eBay page.`,
  });
  return { id, listingIds };
}

type LockedBatch = { id: string; status: BatchStatus; assignee_id: string; created_by: string | null };

async function lockPendingBatch(tx: SqlLike, batchId: string): Promise<LockedBatch> {
  const [b] = await tx<LockedBatch[]>`
    SELECT id, status, assignee_id, created_by FROM ebay_batches WHERE id = ${batchId} FOR UPDATE
  `;
  if (!b) throw new BatchRefusal(404, 'Not found');
  if (b.status !== 'Pending') throw new BatchRefusal(409, `batch ${batchId} is already ${b.status}`);
  return b;
}

// Batch first, then its lines in id order: the one lock order for a batch.
async function lockLines(tx: SqlLike, batchId: string) {
  return tx<{ id: string; status: string; qty: number; inventory_id: string | null }[]>`
    SELECT id, status, qty, inventory_id FROM ebay_listings
    WHERE batch_id = ${batchId} AND status = 'Offered'
    ORDER BY id FOR UPDATE
  `;
}

/**
 * The worker's answer, line by line: every Offered line of the batch is named
 * once, as accepted or rejected. A manager may answer for the worker.
 */
export async function decideBatchTx(
  tx: SqlLike,
  f: { actor: User; batchId: string; acceptIds: string[]; rejectIds: string[]; rejectNote: string | null },
): Promise<{ status: BatchStatus; accepted: string[]; rejected: string[] }> {
  const b = await lockPendingBatch(tx, f.batchId);
  if (f.actor.role !== 'manager' && f.actor.id !== b.assignee_id) {
    throw new BatchRefusal(403, 'this batch was sent to someone else');
  }
  const lines = await lockLines(tx, f.batchId);
  const accept = new Set(f.acceptIds);
  const reject = new Set(f.rejectIds);
  const named = [...accept, ...reject];
  const lineIds = new Set(lines.map(l => l.id));
  if (named.length !== accept.size + reject.size || [...accept].some(id => reject.has(id))) {
    throw new BatchRefusal(400, 'name each line once, as accepted or rejected');
  }
  if (named.length !== lineIds.size || named.some(id => !lineIds.has(id))) {
    throw new BatchRefusal(400, `name every line of ${f.batchId}: ${[...lineIds].join(', ')}`);
  }
  if (reject.size > 0 && !f.rejectNote) throw new BatchRefusal(400, 'say why the rejected lines were turned down');

  for (const l of lines) {
    if (accept.has(l.id)) {
      await tx`UPDATE ebay_listings SET status = 'Queued', updated_at = NOW() WHERE id = ${l.id}`;
      await listingEvent(tx, l.id, f.actor.id, 'accepted', { from: 'Offered', to: 'Queued', detail: { batchId: f.batchId } });
    } else {
      await endListingTx(tx, l.id, f.actor.id, {
        from: 'Offered', inventoryId: l.inventory_id, remaining: l.qty, reason: 'rejected', note: f.rejectNote,
        detail: { batchId: f.batchId },
      });
    }
  }
  const status: BatchStatus = accept.size > 0 ? 'Confirmed' : 'Rejected';
  await tx`
    UPDATE ebay_batches
       SET status = ${status}, decided_by = ${f.actor.id}, decided_at = NOW(), reject_note = ${f.rejectNote}
     WHERE id = ${f.batchId}
  `;
  if (b.created_by && b.created_by !== f.actor.id) {
    await notify(tx, {
      userId: b.created_by, kind: 'ebay_batch', icon: 'tag', tone: reject.size > 0 ? 'warn' : 'pos',
      title: `${f.actor.name} ${status === 'Confirmed' ? 'confirmed' : 'rejected'} eBay batch ${f.batchId}`,
      body: reject.size > 0
        ? `${accept.size} accepted, ${reject.size} turned down: ${f.rejectNote}`
        : `All ${accept.size} accepted.`,
    });
  }
  return { status, accepted: [...accept].sort(), rejected: [...reject].sort() };
}

/** A manager takes back a batch nobody has answered yet; its units go back to their lots. */
export async function cancelBatchTx(tx: SqlLike, f: { actor: User; batchId: string; note: string | null }): Promise<void> {
  if (f.actor.role !== 'manager') throw new BatchRefusal(403, 'only a manager can cancel a batch');
  const b = await lockPendingBatch(tx, f.batchId);
  for (const l of await lockLines(tx, f.batchId)) {
    await endListingTx(tx, l.id, f.actor.id, {
      from: 'Offered', inventoryId: l.inventory_id, remaining: l.qty, reason: 'cancelled', note: f.note,
      detail: { batchId: f.batchId },
    });
  }
  await tx`
    UPDATE ebay_batches SET status = 'Cancelled', decided_by = ${f.actor.id}, decided_at = NOW()
     WHERE id = ${f.batchId}
  `;
  if (b.assignee_id !== f.actor.id) {
    await notify(tx, {
      userId: b.assignee_id, kind: 'ebay_batch', icon: 'tag',
      title: `${f.actor.name} took back eBay batch ${f.batchId}`, body: f.note ?? '',
    });
  }
}
