// Review mode: a manager's count of a PO against the box that arrived, and
// the sell order sheet that prices it.
import { Hono } from 'hono';
import { getDb } from '../../db';
import { UUID_RE } from '../../lib/pagination';
import { writeOrderEvent, type SqlLike } from '../../services/orderAudit';
import { notify } from '../../lib/notify';
import { poLineOrder } from '../../lib/poLineNo';
import { ramShortCode } from '@recycle-erp/shared';
import { canonPartNumberJs } from '../../lib/part-number';
import { allLimited } from '../../lib/concurrency';
import { convertToUsd, getLatestRateToUsd, isSupportedCurrency } from '../../lib/fx';
import { readPriceSheetUpload, type SheetPriceRow } from '../../services/priceSheet';
import { type OrdersEnv } from './shared';

const checksRoutes = new Hono<OrdersEnv>();

// ── Box check: a manager counting a PO against the box that arrived.
// Whole-endpoint gate on the raw role, like the other manager-only doors: a
// manager previewing as a purchaser is still the one holding the box.
const CHECK_FLAG_REASONS = ['missing', 'short', 'wrong_part', 'damaged', 'not_as_described'] as const;
type CheckFlagReason = typeof CHECK_FLAG_REASONS[number];
const CHECK_NOTE_MAX = 500;

type CheckOrderRow = { id: string; user_id: string; archived_at: Date | null };
async function checkOrder(sql: SqlLike, id: string): Promise<CheckOrderRow | undefined> {
  return (await sql<CheckOrderRow[]>`
    SELECT id, user_id, archived_at FROM orders WHERE id = ${id} LIMIT 1`)[0];
}

async function readChecks(sql: SqlLike, id: string) {
  const lines = await sql<{
    line_id: string; counted: number; flag_reason: CheckFlagReason | null;
    flag_note: string | null; checked_at: Date | null; flag_sent_at: Date | null;
  }[]>`
    SELECT k.line_id, k.counted, k.flag_reason, k.flag_note, k.checked_at, k.flag_sent_at
    FROM order_line_checks k JOIN order_lines l ON l.id = k.line_id
    WHERE l.order_id = ${id}`;
  const extras = await sql<{
    id: string; part_number: string; note: string | null; created_at: Date; sent_at: Date | null;
  }[]>`
    SELECT id, part_number, note, created_at, sent_at FROM order_check_extras
    WHERE order_id = ${id} ORDER BY created_at ASC, id ASC`;
  return {
    lines: lines.map((r) => ({
      lineId: r.line_id, counted: r.counted, flagReason: r.flag_reason,
      flagNote: r.flag_note, checkedAt: r.checked_at, flagSentAt: r.flag_sent_at,
    })),
    extras: extras.map((r) => ({
      id: r.id, partNumber: r.part_number, note: r.note, createdAt: r.created_at, sentAt: r.sent_at,
    })),
  };
}

// undefined = present but not text (a 400); null = empty.
function cleanCheckNote(v: unknown): string | null | undefined {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string') return undefined;
  return v.trim().slice(0, CHECK_NOTE_MAX) || null;
}

checksRoutes.get('/:id/checks', async (c) => {
  if (c.var.user.role !== 'manager') return c.json({ error: 'Forbidden' }, 403);
  const sql = getDb(c.env);
  const id = c.req.param('id');
  if (!await checkOrder(sql, id)) return c.json({ error: 'Not found' }, 404);
  return c.json(await readChecks(sql, id));
});

checksRoutes.put('/:id/checks/:lineId', async (c) => {
  const u = c.var.user;
  if (u.role !== 'manager') return c.json({ error: 'Forbidden' }, 403);
  const sql = getDb(c.env);
  const id = c.req.param('id');
  const lineId = c.req.param('lineId');
  const order = await checkOrder(sql, id);
  if (!order || !UUID_RE.test(lineId)) return c.json({ error: 'Not found' }, 404);
  if (order.archived_at) return c.json({ error: 'Order is archived — unarchive it first' }, 409);

  const body = (await c.req.json().catch(() => null)) as
    { counted?: unknown; checked?: unknown; flagReason?: unknown; flagNote?: unknown } | null;
  if (!body) return c.json({ error: 'invalid body' }, 400);
  // The stock column, not what was bought: units already sold aren't in the
  // box. A Sold line's qty is its last sale, so it has none.
  const line = (await sql<{ qty: number }[]>`
    SELECT CASE WHEN status = 'Sold' THEN 0 ELSE qty END AS qty
    FROM order_lines WHERE id = ${lineId} AND order_id = ${id} LIMIT 1`)[0];
  if (!line) return c.json({ error: 'Not found' }, 404);
  const counted = body.counted;
  if (typeof counted !== 'number' || !Number.isInteger(counted) || counted < 0 || counted > line.qty) {
    return c.json({ error: `counted must be a whole number from 0 to ${line.qty}` }, 400);
  }
  const reason = body.flagReason ?? null;
  if (reason !== null && !CHECK_FLAG_REASONS.includes(reason as CheckFlagReason)) {
    return c.json({ error: 'Unknown flag reason' }, 400);
  }
  const note = cleanCheckNote(body.flagNote);
  if (note === undefined) return c.json({ error: 'flagNote must be text' }, 400);
  if (body.checked !== undefined && typeof body.checked !== 'boolean') {
    return c.json({ error: 'checked must be true or false' }, 400);
  }
  // The count starts at the line's qty, so a full count no longer means the
  // manager looked: checked is its own answer. A bundle from before that
  // change sends none, and meant "full count" by it.
  const checked = body.checked ?? counted === line.qty;

  await sql`
    INSERT INTO order_line_checks (line_id, counted, flag_reason, flag_note, checked_at, updated_by, updated_at)
    VALUES (${lineId}, ${counted}, ${reason as string | null}, ${reason ? note : null},
            ${checked ? sql`NOW()` : null}, ${u.id}, NOW())
    ON CONFLICT (line_id) DO UPDATE SET
      counted = EXCLUDED.counted,
      flag_reason = EXCLUDED.flag_reason,
      flag_note = EXCLUDED.flag_note,
      checked_at = CASE WHEN ${checked} THEN COALESCE(order_line_checks.checked_at, NOW()) END,
      -- A changed flag is a new message; a count-only write keeps the stamp.
      flag_sent_at = CASE
        WHEN order_line_checks.flag_reason IS DISTINCT FROM EXCLUDED.flag_reason
          OR order_line_checks.flag_note IS DISTINCT FROM EXCLUDED.flag_note THEN NULL
        ELSE order_line_checks.flag_sent_at END,
      updated_by = EXCLUDED.updated_by,
      updated_at = NOW()`;
  return c.json(await readChecks(sql, id));
});

checksRoutes.post('/:id/checks/extras', async (c) => {
  const u = c.var.user;
  if (u.role !== 'manager') return c.json({ error: 'Forbidden' }, 403);
  const sql = getDb(c.env);
  const id = c.req.param('id');
  const order = await checkOrder(sql, id);
  if (!order) return c.json({ error: 'Not found' }, 404);
  if (order.archived_at) return c.json({ error: 'Order is archived — unarchive it first' }, 409);
  const body = (await c.req.json().catch(() => null)) as { partNumber?: unknown; note?: unknown } | null;
  const pn = typeof body?.partNumber === 'string' ? body.partNumber.trim().slice(0, 120) : '';
  if (!pn) return c.json({ error: 'partNumber is required' }, 400);
  const note = cleanCheckNote(body?.note);
  if (note === undefined) return c.json({ error: 'note must be text' }, 400);
  await sql`
    INSERT INTO order_check_extras (order_id, part_number, note, created_by)
    VALUES (${id}, ${pn}, ${note}, ${u.id})`;
  return c.json(await readChecks(sql, id), 201);
});

checksRoutes.delete('/:id/checks/extras/:extraId', async (c) => {
  if (c.var.user.role !== 'manager') return c.json({ error: 'Forbidden' }, 403);
  const sql = getDb(c.env);
  const id = c.req.param('id');
  const extraId = c.req.param('extraId');
  const order = await checkOrder(sql, id);
  if (!order || !UUID_RE.test(extraId)) return c.json({ error: 'Not found' }, 404);
  if (order.archived_at) return c.json({ error: 'Order is archived — unarchive it first' }, 409);
  const gone = await sql`DELETE FROM order_check_extras WHERE id = ${extraId} AND order_id = ${id}`;
  if (gone.count === 0) return c.json({ error: 'Not found' }, 404);
  return c.json(await readChecks(sql, id));
});

// The flags go to the purchaser as a notification and stay on the order's
// history. The stage is left alone: what happens next is a conversation, not
// a transition.  Only what hasn't gone out yet is sent, so a second click — or
// a second manager opening the page — doesn't repeat the message.
checksRoutes.post('/:id/checks/send', async (c) => {
  const u = c.var.user;
  if (u.role !== 'manager') return c.json({ error: 'Forbidden' }, 403);
  const sql = getDb(c.env);
  const id = c.req.param('id');
  const order = await checkOrder(sql, id);
  if (!order) return c.json({ error: 'Not found' }, 404);
  if (order.archived_at) return c.json({ error: 'Order is archived — unarchive it first' }, 409);

  const sent = await sql.begin(async (tx) => {
    const flags = await tx<{
      line_id: string; product_no: number; part_number: string | null; qty: number; counted: number;
      flag_reason: CheckFlagReason; flag_note: string | null;
    }[]>`
      SELECT l.id AS line_id, l.product_no, l.part_number, l.qty, k.counted, k.flag_reason, k.flag_note
      FROM order_line_checks k JOIN order_lines l ON l.id = k.line_id
      WHERE l.order_id = ${id} AND k.flag_reason IS NOT NULL AND k.flag_sent_at IS NULL
      ORDER BY ${poLineOrder(tx, 'l')}
      FOR UPDATE OF k`;
    const extras = await tx<{ id: string; part_number: string; note: string | null }[]>`
      SELECT id, part_number, note FROM order_check_extras
      WHERE order_id = ${id} AND sent_at IS NULL ORDER BY created_at ASC, id ASC
      FOR UPDATE`;
    if (flags.length === 0 && extras.length === 0) return null;
    if (flags.length) {
      await tx`UPDATE order_line_checks SET flag_sent_at = NOW()
               WHERE line_id IN ${tx(flags.map((f) => f.line_id))}`;
    }
    if (extras.length) {
      await tx`UPDATE order_check_extras SET sent_at = NOW()
               WHERE id IN ${tx(extras.map((x) => x.id))}`;
    }

    const detail = {
      flags: flags.map((f) => ({
        lineId: f.line_id, no: f.product_no, partNumber: f.part_number, qty: f.qty, counted: f.counted,
        reason: f.flag_reason, note: f.flag_note,
      })),
      extras: extras.map((x) => ({ partNumber: x.part_number, note: x.note })),
    };
    await writeOrderEvent(tx, id, u.id, 'box_check_flagged', detail);
    if (order.user_id !== u.id) {
      const n = flags.length + extras.length;
      await notify(tx, {
        userId: order.user_id,
        kind: 'box_check',
        tone: 'warn',
        icon: 'flag',
        title: `${id}: ${n} ${n === 1 ? 'problem' : 'problems'} found in the box`,
        body: [
          ...flags.map((f) => `#${f.product_no}${f.part_number ? ` ${f.part_number}` : ''}: ${f.flag_reason.replace(/_/g, ' ')}`
            + (f.flag_note ? ` (${f.flag_note})` : '')),
          ...extras.map((x) => `Extra item ${x.part_number}` + (x.note ? ` (${x.note})` : '')),
        ].join('\n'),
      });
    }
    return detail;
  });
  if (!sent) {
    return c.json({ error: 'Nothing new to send — every flag and extra item has already gone to the purchaser.' }, 409);
  }
  return c.json({
    ...await readChecks(sql, id),
    ok: true, sentFlags: sent.flags.length, sentExtras: sent.extras.length, notified: order.user_id !== u.id,
  });
});

// ── Pricing from a sell order sheet: the quote a buyer sent back, read by
// part number against this PO's lines. Writes nothing. Review mode writes
// each price the manager applies through the inventory line PATCH, the road
// a typed price takes, so every one is audited as `priced` the same way.
type SheetCell = {
  sheet: string;
  rowNumber: number;
  rawPrice: string;
  /** The currency the row names, or the one the sheet was read in. */
  currency: string;
  /** US dollars; null when the row has no usable price, 0 on a "not buying" row. */
  price: number | null;
  /** The yuan a converted price came from. */
  listedPrice?: number;
};
type SheetCellStatus = 'ok' | 'zero' | 'no-price' | 'invalid-price' | 'other-currency';
type SheetSkipStatus = 'no-price' | 'invalid-price' | 'other-currency';

type SheetLineMatch =
  | { lineId: string; status: 'matched'; cell: SheetCell }
  | { lineId: string; status: 'no-part' | 'not-in-sheet' }
  | { lineId: string; status: SheetSkipStatus; cell: SheetCell }
  // The sheet prices the part more than once, differently, or prices it and
  // also lists it at 0: which is meant is not something the file says.
  | { lineId: string; status: 'conflict'; cells: SheetCell[] };

checksRoutes.post('/:id/price-sheet/preview', async (c) => {
  if (c.var.user.role !== 'manager') return c.json({ error: 'Forbidden' }, 403);
  const sql = getDb(c.env);
  const id = c.req.param('id');
  const order = await checkOrder(sql, id);
  if (!order) return c.json({ error: 'Not found' }, 404);
  if (order.archived_at) return c.json({ error: 'Order is archived — unarchive it first' }, 409);

  const upload = await readPriceSheetUpload(await c.req.formData().catch(() => null));
  if (!upload.ok) return c.json(upload.body, upload.status);
  const { rows: sheetRows, listCurrency } = upload;

  const currencyOf = (s: SheetPriceRow) => s.currency ?? listCurrency;
  const [lines, cny] = await allLimited([
    () => sql<{ id: string; category: string; brand: string | null; part_number: string | null; chip_number: string | null }[]>`
      SELECT id, category, brand, part_number, chip_number FROM order_lines WHERE order_id = ${id}`,
    () => (sheetRows.some(s => currencyOf(s) === 'CNY') ? getLatestRateToUsd(sql, 'CNY') : Promise.resolve(null)),
  ]);

  // Every sheet row read once, into dollars or the reason it has none, under
  // its canonical part number. Junk like '-' canonicalises to '' and is no
  // part at all.
  const byPart = new Map<string, { cell: SheetCell; status: SheetCellStatus; shortCodes?: (string | null)[] }[]>();
  for (const s of sheetRows) {
    if (!s.canonPart) continue;
    const currency = currencyOf(s);
    const usd = s.price !== null && currency === 'CNY' ? convertToUsd(s.price, cny!.rate) : s.price;
    const cell: SheetCell = {
      sheet: s.sheet, rowNumber: s.rowNumber, rawPrice: s.rawPrice, currency, price: null,
    };
    // A 0 on a quote means "not buying", as on the Market import — and so do
    // yuan that convert to under a cent. Unlike a blank, it says something.
    const status: SheetCellStatus = s.priceKind === 'empty' ? 'no-price'
      : s.priceKind === 'invalid' ? 'invalid-price'
        : !isSupportedCurrency(currency) ? 'other-currency'
          : usd === 0 ? 'zero'
            : 'ok';
    if (status === 'ok' || status === 'zero') {
      cell.price = usd;
      if (currency === 'CNY') cell.listedPrice = s.price!;
    }
    const at = byPart.get(s.canonPart);
    if (at) at.push({ cell, status, shortCodes: s.shortCodes });
    else byPart.set(s.canonPart, [{ cell, status, shortCodes: s.shortCodes }]);
  }

  const onPo = new Set<string>();
  const matches: SheetLineMatch[] = lines.map((l) => {
    const canon = canonPartNumberJs(l.part_number);
    if (!canon) return { lineId: l.id, status: 'no-part' };
    onPo.add(canon);
    const code = l.category === 'RAM'
      ? ramShortCode({ brand: l.brand, partNumber: l.part_number, chipNumber: l.chip_number }) : null;
    // One Micron module number can carry several dies at different prices.
    // An older quote with no Short code column still matches by part alone.
    // A line whose die is not known yet (no chip marking) falls back to every
    // row of its part: several dies at several prices read as a conflict.
    const rows = byPart.get(canon);
    const exact = rows?.filter(r => l.category !== 'RAM'
      || r.shortCodes === undefined || r.shortCodes.includes(code));
    const reads = exact?.length || code !== null ? exact : rows;
    if (!reads?.length) return { lineId: l.id, status: 'not-in-sheet' };
    const priced = reads.filter(r => r.status === 'ok').map(r => r.cell);
    const zeros = reads.filter(r => r.status === 'zero').map(r => r.cell);
    if (priced.length === 0) {
      const last = reads[reads.length - 1]!;
      // A part listed only at 0 has no price to take.
      const status = last.status === 'zero' ? 'no-price' : last.status as SheetSkipStatus;
      return { lineId: l.id, status, cell: last.cell };
    }
    // The same price listed twice is one price; the last row is the one cited.
    const cents = new Set(priced.map(p => Math.round(p.price! * 100)));
    if (cents.size > 1 || zeros.length > 0) {
      const cells = reads.filter(r => r.status === 'ok' || r.status === 'zero').map(r => r.cell);
      return { lineId: l.id, status: 'conflict', cells };
    }
    return { lineId: l.id, status: 'matched', cell: priced[priced.length - 1]! };
  });
  // Parts the sheet prices that no line of this PO carries; a blank or a
  // repeat is not another part.
  const notOnPo = new Set<string>();
  for (const [canon, reads] of byPart) {
    if (!onPo.has(canon) && reads.some(r => r.status === 'ok')) notOnPo.add(canon);
  }

  const fx = cny && { oneUsdInQuote: 1 / cny.rate, source: cny.source };
  return c.json({ fx, lines: matches, notOnPo: notOnPo.size });
});

// What the sell orders naming this PO's lines are charging, for Review mode to
// write through the line PATCH. Open orders count, unlike the final sell price:
// a PO under review is usually sold on one that has not closed yet. No order id
// or customer travels here, since the price is all the fill needs.
checksRoutes.get('/:id/sell-order-prices', async (c) => {
  if (c.var.user.role !== 'manager') return c.json({ error: 'Forbidden' }, 403);
  const sql = getDb(c.env);
  const id = c.req.param('id');
  if (!await checkOrder(sql, id)) return c.json({ error: 'Not found' }, 404);
  const rows = await sql<{ line_id: string; price: number }[]>`
    SELECT ol.id AS line_id,
           ROUND(SUM(sol.qty * sol.unit_price) / SUM(sol.qty), 2)::float AS price
    FROM order_lines ol
    JOIN sell_order_lines sol ON sol.inventory_id = ol.id
    JOIN sell_orders so ON so.id = sol.sell_order_id
    -- A sell line at 0 is unpriced or held at zero: neither says what the units fetch.
    WHERE ol.order_id = ${id} AND so.status <> 'Closed' AND so.archived_at IS NULL
      AND sol.qty > 0 AND sol.unit_price > 0
    GROUP BY ol.id`;
  return c.json({ lines: rows.map(r => ({ lineId: r.line_id, price: r.price })) });
});

export default checksRoutes;
