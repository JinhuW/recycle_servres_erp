import { describe, it, expect, beforeEach } from 'vitest';
import { resetDb, getTestDb } from './helpers/db';
import { api } from './helpers/app';
import { loginAs, ALEX, EBAY, MARCUS, PRIYA } from './helpers/auth';
import { freeSellableLine } from './helpers/inventory';

type Batch = {
  id: string; status: string; units: number; rejectNote: string | null;
  assignee: { id: string; name: string };
  lines: { id: string; status: string; qty: number; assignee: { id: string } | null; lot: { inventoryId: string } | null }[];
};

async function userId(email: string): Promise<string> {
  const [{ id }] = await getTestDb()<{ id: string }[]>`SELECT id FROM users WHERE email = ${email}`;
  return id;
}

async function freeQty(lineId: string): Promise<number> {
  const [{ held, qty }] = await getTestDb()<{ held: number; qty: number }[]>`
    SELECT l.qty,
           (SELECT COALESCE(SUM(qty), 0)::int FROM ebay_listings
             WHERE inventory_id = l.id AND status IN ('Offered', 'Queued', 'Listed')) AS held
    FROM order_lines l WHERE l.id = ${lineId}`;
  return qty - held;
}

async function send(token: string, assigneeId: string, lines: { inventoryId: string; qty: number; listPrice?: number }[]) {
  return api<{ id: string; listingIds: string[]; error?: string; inventoryId?: string }>('POST', '/api/ebay/batches', {
    token, body: { assigneeId, note: 'check these', lines: lines.map(l => ({ listPrice: 25, ...l })) },
  });
}

async function batch(token: string, id: string) {
  const r = await api<{ batch: Batch }>('GET', `/api/ebay/batches/${id}`, { token });
  return r;
}

describe('eBay batches', () => {
  beforeEach(async () => { await resetDb(); });

  it('a manager hands lots to the operator; the lines hold their units until answered', async () => {
    const { token: mgr } = await loginAs(ALEX);
    const { token: op } = await loginAs(EBAY);
    const opId = await userId(EBAY);
    const a = await freeSellableLine(mgr, 2);
    const b = await freeSellableLine(mgr, 2, new Set([a.id]));
    const freeA = await freeQty(a.id);

    const r = await send(mgr, opId, [{ inventoryId: a.id, qty: 2 }, { inventoryId: b.id, qty: 1 }]);
    expect(r.status).toBe(201);
    expect(r.body.id).toMatch(/^EBB-\d+$/);
    expect(r.body.listingIds).toHaveLength(2);
    expect(await freeQty(a.id)).toBe(freeA - 2);

    // Too many from a lot already held: all or nothing, and the lot is named.
    const over = await send(mgr, opId, [{ inventoryId: b.id, qty: 1 }, { inventoryId: a.id, qty: freeA }]);
    expect(over.status).toBe(400);
    expect(over.body.inventoryId).toBe(a.id);
    expect((await getTestDb()`SELECT 1 FROM ebay_batches`).length).toBe(1);

    // The operator is told, sees it in their queue and the badge, and the
    // lines are not on the ordinary desk tabs yet.
    const [note] = await getTestDb()<{ title: string }[]>`
      SELECT title FROM notifications WHERE user_id = ${opId} AND kind = 'ebay_batch'`;
    expect(note.title).toContain(r.body.id);
    expect((await api<{ pending: number }>('GET', '/api/ebay/batches/count', { token: op })).body.pending).toBe(1);
    const mine = await api<{ batches: Batch[] }>('GET', '/api/ebay/batches', { token: op });
    expect(mine.body.batches.map(x => x.id)).toEqual([r.body.id]);
    expect(mine.body.batches[0].units).toBe(3);
    const desk = await api<{ rows: { id: string }[]; counts: { Batches: number } }>('GET', '/api/ebay/listings', { token: op });
    expect(desk.body.rows.some(x => r.body.listingIds.includes(x.id))).toBe(false);
    expect(desk.body.counts.Batches).toBe(1);

    // An Offered line can't be worked before the batch is answered.
    const end = await api('POST', `/api/ebay/listings/${r.body.listingIds[0]}/end`, { token: mgr, body: { reason: 'cancelled' } });
    expect(end.status).toBe(409);
  });

  it('only an eBay-desk member can be the assignee', async () => {
    const { token: mgr } = await loginAs(ALEX);
    const a = await freeSellableLine(mgr, 1);
    expect((await send(mgr, await userId(PRIYA), [{ inventoryId: a.id, qty: 1 }])).status).toBe(400);
    await getTestDb()`UPDATE users SET ebay_access = TRUE WHERE email = ${PRIYA}`;
    expect((await send(mgr, await userId(PRIYA), [{ inventoryId: a.id, qty: 1 }])).status).toBe(201);
    const { token: op } = await loginAs(EBAY);
    expect((await send(op, await userId(EBAY), [{ inventoryId: a.id, qty: 1 }])).status).toBe(403);
  });

  it('the worker accepts some lines and rejects the rest; rejected units go back', async () => {
    const { token: mgr } = await loginAs(ALEX);
    const { token: op } = await loginAs(EBAY);
    const opId = await userId(EBAY);
    const a = await freeSellableLine(mgr, 1);
    const b = await freeSellableLine(mgr, 1, new Set([a.id]));
    const freeB = await freeQty(b.id);
    const r = await send(mgr, opId, [{ inventoryId: a.id, qty: 1 }, { inventoryId: b.id, qty: 1 }]);
    const [la, lb] = r.body.listingIds;

    // Someone else can't answer it, every line must be named, and a reject needs a reason.
    await getTestDb()`UPDATE users SET ebay_access = TRUE WHERE email = ${MARCUS}`;
    const { token: other } = await loginAs(MARCUS);
    expect((await api('POST', `/api/ebay/batches/${r.body.id}/decide`, { token: other, body: { accept: [la, lb] } })).status).toBe(403);
    expect((await batch(other, r.body.id)).status).toBe(404);
    expect((await api('POST', `/api/ebay/batches/${r.body.id}/decide`, { token: op, body: { accept: [la] } })).status).toBe(400);
    expect((await api('POST', `/api/ebay/batches/${r.body.id}/decide`, { token: op, body: { accept: [la], reject: [lb] } })).status).toBe(400);

    const d = await api<{ status: string }>('POST', `/api/ebay/batches/${r.body.id}/decide`, {
      token: op, body: { accept: [la], reject: [lb], rejectNote: 'not on the shelf' },
    });
    expect(d.status).toBe(200);
    expect(d.body.status).toBe('Confirmed');
    const got = (await batch(mgr, r.body.id)).body.batch;
    expect(got.status).toBe('Confirmed');
    expect(got.rejectNote).toBe('not on the shelf');
    const byId = new Map(got.lines.map(l => [l.id, l]));
    expect(byId.get(la)?.status).toBe('Queued');
    expect(byId.get(la)?.assignee?.id).toBe(opId);
    expect(byId.get(lb)?.status).toBe('Ended');
    expect(await freeQty(b.id)).toBe(freeB);

    // The manager hears back; a second answer is refused.
    const [back] = await getTestDb()<{ tone: string }[]>`
      SELECT n.tone FROM notifications n JOIN users u ON u.id = n.user_id
      WHERE u.email = ${ALEX} AND n.kind = 'ebay_batch'`;
    expect(back.tone).toBe('warn');
    expect((await api('POST', `/api/ebay/batches/${r.body.id}/decide`, { token: op, body: { accept: [la] } })).status).toBe(409);
  });

  it('rejecting every line rejects the batch; a manager can cancel a pending one', async () => {
    const { token: mgr } = await loginAs(ALEX);
    const { token: op } = await loginAs(EBAY);
    const opId = await userId(EBAY);
    const a = await freeSellableLine(mgr, 2);
    const free = await freeQty(a.id);
    const r1 = await send(mgr, opId, [{ inventoryId: a.id, qty: 1 }]);
    const d = await api<{ status: string }>('POST', `/api/ebay/batches/${r1.body.id}/decide`, {
      token: op, body: { reject: r1.body.listingIds, rejectNote: 'damaged' },
    });
    expect(d.body.status).toBe('Rejected');

    const r2 = await send(mgr, opId, [{ inventoryId: a.id, qty: 2 }]);
    expect(await freeQty(a.id)).toBe(free - 2);
    expect((await api('POST', `/api/ebay/batches/${r2.body.id}/cancel`, { token: op, body: {} })).status).toBe(403);
    expect((await api('POST', `/api/ebay/batches/${r2.body.id}/cancel`, { token: mgr, body: {} })).status).toBe(200);
    expect(await freeQty(a.id)).toBe(free);
    expect((await batch(mgr, r2.body.id)).body.batch.status).toBe('Cancelled');
    expect((await api<{ pending: number }>('GET', '/api/ebay/batches/count', { token: op })).body.pending).toBe(0);
  });

  it("an assigned listing is its worker's: others neither see nor work it", async () => {
    const { token: mgr } = await loginAs(ALEX);
    const { token: op } = await loginAs(EBAY);
    await getTestDb()`UPDATE users SET ebay_access = TRUE WHERE email = ${MARCUS}`;
    const { token: other } = await loginAs(MARCUS);
    const a = await freeSellableLine(mgr, 3);
    const shared = await api<{ ids: string[] }>('POST', '/api/ebay/listings', {
      token: mgr, body: { inventoryId: a.id, listings: [{ qty: 1, listPrice: 10 }] },
    });
    const r = await send(mgr, await userId(EBAY), [{ inventoryId: a.id, qty: 2 }]);
    const [mine] = r.body.listingIds;
    await api('POST', `/api/ebay/batches/${r.body.id}/decide`, { token: op, body: { accept: [mine] } });

    const ids = async (token: string, q = '') =>
      (await api<{ rows: { id: string }[] }>('GET', `/api/ebay/listings?status=Queued${q}`, { token })).body.rows.map(x => x.id);
    expect(await ids(op)).toEqual(expect.arrayContaining([mine, shared.body.ids[0]]));
    expect(await ids(other)).toContain(shared.body.ids[0]);
    expect(await ids(other)).not.toContain(mine);
    expect(await ids(mgr, '&assignee=none')).not.toContain(mine);
    expect(await ids(op, '&assignee=me')).toEqual([mine]);

    expect((await api('GET', `/api/ebay/listings/${mine}`, { token: other })).status).toBe(403);
    expect((await api('PATCH', `/api/ebay/listings/${mine}`, { token: other, body: { title: 'x' } })).status).toBe(403);
    expect((await api('PATCH', `/api/ebay/listings/${mine}`, { token: op, body: { title: 'x' } })).status).toBe(200);
    expect((await api('PATCH', `/api/ebay/listings/${mine}`, { token: mgr, body: { title: 'y' } })).status).toBe(200);

    // A split keeps the parts on the same desk.
    const split = await api<{ newIds: string[] }>('POST', `/api/ebay/listings/${mine}/split`, {
      token: op, body: { parts: [{ qty: 1, listPrice: 5 }, { qty: 1, listPrice: 5 }] },
    });
    expect(split.status).toBe(201);
    const [part] = await getTestDb()<{ assignee_id: string; batch_id: string }[]>`
      SELECT assignee_id, batch_id FROM ebay_listings WHERE id = ${split.body.newIds[0]}`;
    expect(part).toEqual({ assignee_id: await userId(EBAY), batch_id: r.body.id });
  });
});
