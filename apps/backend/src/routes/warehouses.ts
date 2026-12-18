import { Hono } from 'hono';
import { getDb } from '../db';
import { clampLimit } from '../lib/pagination';
import { effectiveRole } from '../lib/role';
import type { SqlLike } from '../db';
import type { Env, User } from '../types';

const warehouses = new Hono<{ Bindings: Env; Variables: { user: User } }>();

// ── helpers ─────────────────────────────────────────────────────────────────

const norm = (s: unknown) => (typeof s === 'string' ? s.trim() : '');

// Optional-string field: undefined → leave column alone; null/'' → clear;
// non-empty → trim and use.
type FieldUpdate<T> =
  | { set: true; value: T | null }
  | { set: true; invalid: string }
  | { set: false };

const optionalString = (raw: unknown): FieldUpdate<string> => {
  if (raw === undefined) return { set: false };
  if (raw === null) return { set: true, value: null };
  if (typeof raw !== 'string') return { set: true, invalid: 'must be a string' };
  const t = raw.trim();
  return { set: true, value: t === '' ? null : t };
};

type DetailInput = {
  managerUserId?: FieldUpdate<string>;
  timezone?: FieldUpdate<string>;
  // Legacy free text. Not an address *part* — see syncDerivedAddress.
  address?: FieldUpdate<string>;
  shipContactName?: FieldUpdate<string>;
  shipPhone?: FieldUpdate<string>;
  shipStreet1?: FieldUpdate<string>;
  shipStreet2?: FieldUpdate<string>;
  shipCity?: FieldUpdate<string>;
  shipState?: FieldUpdate<string>;
  shipZip?: FieldUpdate<string>;
  shipCountry?: FieldUpdate<string>;
};

function parseDetails(body: Record<string, unknown>): { input: DetailInput; error: string | null } {
  const input: DetailInput = {
    managerUserId: optionalString(body.managerUserId),
    timezone:      optionalString(body.timezone),
    address:       optionalString(body.address),
    shipContactName: optionalString(body.shipContactName),
    shipPhone:       optionalString(body.shipPhone),
    shipStreet1:     optionalString(body.shipStreet1),
    shipStreet2:     optionalString(body.shipStreet2),
    shipCity:        optionalString(body.shipCity),
    shipState:       optionalString(body.shipState),
    shipZip:         optionalString(body.shipZip),
    shipCountry:     optionalString(body.shipCountry),
  };

  for (const [key, f] of Object.entries(input) as [string, FieldUpdate<unknown>][]) {
    if (f && f.set && 'invalid' in f) {
      return { input, error: `${key} ${f.invalid}` };
    }
  }

  return { input, error: null };
}

const val = <T,>(f?: FieldUpdate<T>): T | null => {
  if (!f || !f.set) return null;
  if ('invalid' in f) return null; // shouldn't happen after parseDetails validates
  return f.value;
};

// The six ship-to columns that make up the display line. ship_contact_name and
// ship_phone are deliberately absent — they are not part of an address.
const ADDRESS_PART_KEYS = [
  'shipStreet1', 'shipStreet2', 'shipCity', 'shipState', 'shipZip', 'shipCountry',
] as const satisfies readonly (keyof DetailInput)[];

// `address` is the human-facing display line on cards and pickers; it is derived
// from the structured ship-to so a warehouse's address is typed in exactly one
// place. Recomputed in SQL straight off the stored columns rather than from a
// prior read, so concurrent writers can't compose a line that never existed.
// A NULL country reads as US — the editor sends null for a blank field — and US
// is left off, because "…, CO 80239, US" is noise. Mirrored by migration 0109.
//
// `legacy` is the free text a pre-derivation client still sends in `address`.
// It is a fallback, never a part: the derived line wins whenever the structured
// columns compose one, and the free text is kept only when they compose
// nothing. That client sends all six ship fields on every save, so it always
// counts as touching the address — dropping its `address` outright recomputed
// a warehouse that only ever had free text down to NULL, and a long-lived PWA
// tab saving an unrelated field was enough to erase it.
async function syncDerivedAddress(
  tx: SqlLike, id: string, legacy: string | null,
): Promise<void> {
  await tx`
    UPDATE warehouses SET address = COALESCE(NULLIF(concat_ws(', ',
      NULLIF(concat_ws(', ', ship_street1, ship_street2), ''),
      NULLIF(concat_ws(' ', NULLIF(concat_ws(', ', ship_city, ship_state), ''), ship_zip), ''),
      CASE WHEN upper(coalesce(ship_country, 'US')) <> 'US' THEN upper(ship_country) END
    ), ''), ${legacy})
    WHERE id = ${id}
  `;
}

// True when managerUserId was supplied with a non-null value that does not
// match an existing user (covers unknown ids and malformed uuids). Lets us
// 400 before mutating instead of surfacing a raw FK violation.
//
// Only 22P02 (invalid_text_representation) means "malformed uuid" — the
// only failure that is genuinely the caller's fault. Swallowing everything
// else turned a dead pool into "manager not found", i.e. a 400 telling the
// user their perfectly valid id was invalid. Let those through to a 500,
// where the error log records them.
const PG_INVALID_TEXT_REPRESENTATION = '22P02';

async function managerUserMissing(
  sql: ReturnType<typeof getDb>,
  input: DetailInput,
): Promise<boolean> {
  const f = input.managerUserId;
  if (!f || !f.set || 'invalid' in f || f.value === null) return false;
  try {
    const rows = await sql`SELECT 1 FROM users WHERE id = ${f.value}::uuid`;
    return rows.length === 0;
  } catch (e) {
    if ((e as { code?: string }).code === PG_INVALID_TEXT_REPRESENTATION) return true;
    throw e;
  }
}

type WhRow = Record<string, unknown>;
const toApi = (r: WhRow) => ({
  id: r.id, name: r.name, short: r.short, region: r.region,
  address:       r.address         ?? null,
  managerUserId: r.manager_user_id ?? null,
  manager:       r.manager         ?? null, // users.name  of the linked manager
  managerPhone:  r.manager_phone   ?? null, // users.phone (derived)
  managerEmail:  r.manager_email   ?? null, // users.email (derived)
  timezone:      r.timezone        ?? null,
  active:        (r.active ?? true) as boolean,
  shipContactName: r.ship_contact_name ?? null,
  shipPhone:       r.ship_phone        ?? null,
  shipStreet1:     r.ship_street1      ?? null,
  shipStreet2:     r.ship_street2      ?? null,
  shipCity:        r.ship_city         ?? null,
  shipState:       r.ship_state        ?? null,
  shipZip:         r.ship_zip          ?? null,
  shipCountry:     r.ship_country      ?? null,
});

// The linked manager's contact is a manager's to see; the name stays. The keys
// are left out for everyone else, not nulled.
const toApiFor = (u: User, r: WhRow) => {
  const { managerPhone, managerEmail, ...rest } = toApi(r);
  return effectiveRole(u) === 'manager' ? { ...rest, managerPhone, managerEmail } : rest;
};

// Single source for the warehouse projection: manager name/phone/email are
// derived from the linked users row, never stored on the warehouse.
async function fetchWarehouse(
  sql: ReturnType<typeof getDb>, id: string,
): Promise<WhRow | null> {
  const rows = await sql`
    SELECT w.id, w.name, w.short, w.region, w.address,
           w.timezone, w.active, w.manager_user_id,
           w.ship_contact_name, w.ship_phone, w.ship_street1, w.ship_street2,
           w.ship_city, w.ship_state, w.ship_zip, w.ship_country,
           mu.name AS manager, mu.phone AS manager_phone, mu.email AS manager_email
    FROM warehouses w
    LEFT JOIN users mu ON mu.id = w.manager_user_id
    WHERE w.id = ${id}
  `;
  return (rows[0] as WhRow) ?? null;
}

// ── routes ──────────────────────────────────────────────────────────────────

warehouses.get('/', async (c) => {
  const sql = getDb(c.env);
  const limit = clampLimit(c.req.query('limit'), 200, 500);
  const rows = await sql`
    SELECT w.id, w.name, w.short, w.region, w.address,
           w.timezone, w.active, w.manager_user_id,
           w.ship_contact_name, w.ship_phone, w.ship_street1, w.ship_street2,
           w.ship_city, w.ship_state, w.ship_zip, w.ship_country,
           mu.name AS manager, mu.phone AS manager_phone, mu.email AS manager_email
    FROM warehouses w
    LEFT JOIN users mu ON mu.id = w.manager_user_id
    WHERE w.active = TRUE
    ORDER BY w.region, w.short
    LIMIT ${limit}
  `;
  return c.json({
    items: rows.map((r) => toApiFor(c.var.user, r as WhRow)),
  });
});

warehouses.post('/', async (c) => {
  if (c.var.user.role !== 'manager') return c.json({ error: 'Forbidden' }, 403);
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return c.json({ error: 'invalid body' }, 400);

  const name = norm(body.name);
  const short = norm(body.short).toUpperCase();
  const region = norm(body.region);
  if (!name || !short || !region) {
    return c.json({ error: 'name, short, region are required' }, 400);
  }
  const id = norm(body.id) || `WH-${short}`;

  const { input, error } = parseDetails(body);
  if (error) return c.json({ error }, 400);

  const sql = getDb(c.env);
  if (await managerUserMissing(sql, input)) {
    return c.json({ error: 'managerUserId must reference an existing user' }, 400);
  }
  try {
    const newId = await sql.begin(async (tx) => {
      const ins = await tx`
        INSERT INTO warehouses (
          id, name, short, region,
          manager_user_id, timezone,
          ship_contact_name, ship_phone, ship_street1, ship_street2,
          ship_city, ship_state, ship_zip, ship_country
        )
        VALUES (
          ${id}, ${name}, ${short}, ${region},
          ${val(input.managerUserId)}::uuid,
          ${val(input.timezone)},
          ${val(input.shipContactName)}, ${val(input.shipPhone)},
          ${val(input.shipStreet1)}, ${val(input.shipStreet2)},
          ${val(input.shipCity)}, ${val(input.shipState)},
          ${val(input.shipZip)}, ${val(input.shipCountry)}
        )
        RETURNING id
      `;
      const created = (ins[0] as { id: string }).id;
      await syncDerivedAddress(tx, created, val(input.address));
      return created;
    });
    const row = await fetchWarehouse(sql, newId);
    return c.json(toApiFor(c.var.user, row as WhRow), 201);
  } catch (e) {
    const msg = (e as { message?: string })?.message ?? '';
    if (/duplicate|unique/i.test(msg)) {
      return c.json({ error: `Warehouse "${id}" already exists` }, 409);
    }
    throw e;
  }
});

warehouses.patch('/:id', async (c) => {
  if (c.var.user.role !== 'manager') return c.json({ error: 'Forbidden' }, 403);
  const id = c.req.param('id');
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return c.json({ error: 'invalid body' }, 400);

  // Required-field updates (cannot be cleared): if the key is present it must be non-empty.
  const name   = body.name   !== undefined ? norm(body.name)                : null;
  const short  = body.short  !== undefined ? norm(body.short).toUpperCase() : null;
  const region = body.region !== undefined ? norm(body.region)              : null;
  // Soft-archive flag. Only a real boolean toggles it; absent/other → leave as-is.
  const active = typeof body.active === 'boolean' ? body.active : null;
  if (name === '' || short === '' || region === '') {
    return c.json({ error: 'name, short, region cannot be empty' }, 400);
  }

  const { input, error } = parseDetails(body);
  if (error) return c.json({ error }, 400);

  const sql = getDb(c.env);
  if (await managerUserMissing(sql, input)) {
    return c.json({ error: 'managerUserId must reference an existing user' }, 400);
  }

  const flag = (f?: FieldUpdate<string | number>) => (f?.set ? 1 : 0);
  // Only a body that moves one of the address parts — or that carries the
  // legacy free-text `address` — may rewrite the derived display line; the
  // archive toggle sends { active } alone and must not.
  const touchesAddress =
    ADDRESS_PART_KEYS.some((k) => input[k]?.set) || Boolean(input.address?.set);
  let updated = 0;
  await sql.begin(async (tx) => {
    const r = await tx`
      UPDATE warehouses SET
        name            = COALESCE(${name},   name),
        short           = COALESCE(${short},  short),
        region          = COALESCE(${region}, region),
        manager_user_id = CASE WHEN ${flag(input.managerUserId)}::int = 1 THEN ${val(input.managerUserId)}::uuid ELSE manager_user_id END,
        timezone        = CASE WHEN ${flag(input.timezone)}::int      = 1 THEN ${val(input.timezone)}            ELSE timezone        END,
        ship_contact_name = CASE WHEN ${flag(input.shipContactName)}::int = 1 THEN ${val(input.shipContactName)} ELSE ship_contact_name END,
        ship_phone      = CASE WHEN ${flag(input.shipPhone)}::int     = 1 THEN ${val(input.shipPhone)}           ELSE ship_phone      END,
        ship_street1    = CASE WHEN ${flag(input.shipStreet1)}::int   = 1 THEN ${val(input.shipStreet1)}         ELSE ship_street1    END,
        ship_street2    = CASE WHEN ${flag(input.shipStreet2)}::int   = 1 THEN ${val(input.shipStreet2)}         ELSE ship_street2    END,
        ship_city       = CASE WHEN ${flag(input.shipCity)}::int      = 1 THEN ${val(input.shipCity)}            ELSE ship_city       END,
        ship_state      = CASE WHEN ${flag(input.shipState)}::int     = 1 THEN ${val(input.shipState)}           ELSE ship_state      END,
        ship_zip        = CASE WHEN ${flag(input.shipZip)}::int       = 1 THEN ${val(input.shipZip)}             ELSE ship_zip        END,
        ship_country    = CASE WHEN ${flag(input.shipCountry)}::int   = 1 THEN ${val(input.shipCountry)}         ELSE ship_country    END,
        active          = COALESCE(${active}, active)
      WHERE id = ${id}
      RETURNING id
    `;
    updated = r.length;
    if (updated > 0 && touchesAddress) {
      await syncDerivedAddress(tx, id, val(input.address));
    }
  });
  if (updated === 0) return c.json({ error: 'not found' }, 404);
  const row = await fetchWarehouse(sql, id);
  return c.json(toApiFor(c.var.user, row as WhRow));
});

// DELETE /:id[?transferTo=<warehouseId>]
// Reassigns every warehouses(id) FK before the row is deleted. transfer_orders
// has TWO references: from_warehouse_id (nullable, so safe to NULL out) and
// to_warehouse_id (NOT NULL, so we refuse with 409 unless transferTo names a
// real warehouse to migrate them onto).
warehouses.delete('/:id', async (c) => {
  if (c.var.user.role !== 'manager') return c.json({ error: 'Forbidden' }, 403);
  const id = c.req.param('id');
  const transferToRaw = c.req.query('transferTo');
  const transferTo = transferToRaw && transferToRaw.trim() ? transferToRaw.trim() : null;
  if (transferTo === id) return c.json({ error: 'transferTo must differ from the warehouse being deleted' }, 400);

  const sql = getDb(c.env);

  if (transferTo) {
    const exists = await sql`SELECT id FROM warehouses WHERE id = ${transferTo}`;
    if (exists.length === 0) return c.json({ error: `transferTo warehouse "${transferTo}" not found` }, 404);
  }

  let deleted = 0;
  let blockingTransfers = 0;
  await sql.begin(async (tx) => {
    if (!transferTo) {
      const r = await tx<{ n: number }[]>`
        SELECT COUNT(*)::int AS n FROM transfer_orders WHERE to_warehouse_id = ${id}
      `;
      blockingTransfers = r[0]?.n ?? 0;
      if (blockingTransfers > 0) return;
    }

    await tx`UPDATE orders           SET warehouse_id      = ${transferTo} WHERE warehouse_id      = ${id}`;
    await tx`UPDATE order_lines      SET warehouse_id      = ${transferTo} WHERE warehouse_id      = ${id}`;
    await tx`UPDATE sell_order_lines SET warehouse_id      = ${transferTo} WHERE warehouse_id      = ${id}`;
    await tx`UPDATE transfer_orders  SET from_warehouse_id = ${transferTo} WHERE from_warehouse_id = ${id}`;
    // Both the UPDATE below and the delete's SET NULL write these members' rows;
    // taken in id order first, as a role edit takes them (services/roles.ts).
    await tx`SELECT 1 FROM users WHERE default_warehouse_id = ${id} ORDER BY id FOR NO KEY UPDATE`;
    if (transferTo) {
      await tx`UPDATE transfer_orders SET to_warehouse_id  = ${transferTo} WHERE to_warehouse_id  = ${id}`;
      // ON DELETE SET NULL would leave these purchasers with no home, so new
      // POs stop defaulting to the warehouse their stock is moving to.
      await tx`UPDATE users           SET default_warehouse_id = ${transferTo} WHERE default_warehouse_id = ${id}`;
    }
    const r = await tx`DELETE FROM warehouses WHERE id = ${id} RETURNING id`;
    deleted = r.length;
  });
  if (blockingTransfers > 0) {
    return c.json({
      error: `Cannot delete: ${blockingTransfers} transfer order(s) target this warehouse. Pick a transferTo warehouse or finalize those transfers first.`,
    }, 409);
  }
  if (deleted === 0) return c.json({ error: 'not found' }, 404);
  return c.json({ ok: true });
});

export default warehouses;
