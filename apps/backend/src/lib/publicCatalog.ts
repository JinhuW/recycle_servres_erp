import { createHash } from 'node:crypto';
import type postgres from 'postgres';
import type { SqlLike } from '../db';
import { canonPartCol } from './part-number';
import { log } from './log';
import { committedQtySql, sellableLineStatuses } from './sellCommitment';
import { groupPartLabel, groupPartNumbers, productGroupKey } from './productGroup';

// What the public buyer catalog shows: stock we hold and nobody has claimed.
// Received lines only (no In Transit, Sold or archived), less what a committed
// sell order (Shipped, Awaiting payment) or an active eBay listing holds — the
// ERP's own reservation rule. Drafts and Packing orders reserve nothing here
// either: the desk writes Drafts that name most of the stock, and counting
// them hid two thirds of it from buyers. Products fold the way the grouped
// Inventory view folds them.
//
// The shape is an allowlist. Cost, sell price, PO, warehouse, people and line
// ids never leave this module, nor do photo storage URLs: their keys name the
// PO and the uploaded file, so photos are served by tag through the catalog
// route instead.

export type CatalogProduct = {
  key: string;
  category: string;
  brand: string | null;
  capacity: string | null;
  generation: string | null;
  type: string | null;
  classification: string | null;
  rank: string | null;
  speed: string | null;
  interface: string | null;
  form_factor: string | null;
  description: string | null;
  part_number: string | null;
  /** Every member's part number, for search: part_number is null or a family label once lots differ. */
  part_numbers: string[];
  conditions: string[];
  qty: number;
  /** images[0]; kept for pages loaded before `images` existed. */
  image: string | null;
  images: string[];
};

const RAW_CAP = 5000;
const MAX_IMAGES = 6;

const SPEC = ['brand', 'capacity', 'generation', 'type', 'classification', 'rank', 'speed',
  'interface', 'form_factor', 'description'] as const;

type Row = {
  id: string; category: string; part_number: string | null; canon: string;
  brand: string | null; capacity: string | null; generation: string | null; type: string | null;
  classification: string | null; rank: string | null; speed: string | null; interface: string | null;
  form_factor: string | null; description: string | null; condition: string | null;
  avail: number; images: string[] | null;
};

type SqlFragment = postgres.PendingQuery<postgres.Row[]>;

// Which lines the catalog lists, for `order_lines l JOIN orders o`. The photo
// route checks the same two pieces, so a photo is served exactly while its
// line is on show.
export function catalogLineFilter(sql: SqlLike): SqlFragment {
  return sql`l.status = ANY(${sellableLineStatuses()}::text[]) AND o.archived_at IS NULL AND l.qty > 0`;
}
export function catalogLineAvail(sql: SqlLike): SqlFragment {
  return sql`(l.qty - ${committedQtySql(sql, sql`l.id`)})`;
}

/** Turns a photo tag (`s<label scan id>`, `p<line photo id>`) into the URL the catalog publishes. */
export type PhotoUrl = (tag: string) => string;

export async function loadPublicCatalog(sql: SqlLike, photoUrl: PhotoUrl): Promise<CatalogProduct[]> {
  const rows = (await sql`
    SELECT * FROM (
      SELECT l.id, l.category, l.part_number, ${canonPartCol(sql, sql`l.part_number`)} AS canon,
             l.brand, l.capacity, l.generation, l.type, l.classification, l.rank, l.speed,
             l.interface, l.form_factor, l.description, l.condition,
             ${catalogLineAvail(sql)} AS avail,
             img.images, l.created_at
        FROM order_lines l
        JOIN orders o ON o.id = l.order_id
        -- The label scan first, then the goods photos in strip order. Only
        -- stored objects: dev and tests store 'stub-…' placeholders.
        LEFT JOIN LATERAL (
          SELECT array_agg(u.tag ORDER BY u.rank, u.pos) AS images FROM (
            (SELECT ${PHOTO_SQL.scan(sql)} AS tag, 0 AS rank, 0 AS pos FROM label_scans ls
              WHERE ls.cf_image_id = l.scan_image_id AND ${PHOTO_SQL.scanStored(sql)}
              ORDER BY ls.created_at ASC LIMIT 1)
            UNION ALL
            (SELECT ${PHOTO_SQL.photo(sql)}, 1, p.position FROM order_line_photos p
              WHERE p.order_line_id = l.id AND ${PHOTO_SQL.photoStored(sql)}
              ORDER BY p.position LIMIT ${MAX_IMAGES})
          ) u
        ) img ON TRUE
       WHERE ${catalogLineFilter(sql)}
    ) x
    WHERE x.avail > 0
    ORDER BY x.created_at DESC
    LIMIT ${RAW_CAP}
  `) as unknown as Row[];
  if (rows.length === RAW_CAP) log.warn('public catalog hit RAW_CAP', { cap: RAW_CAP });

  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const key = productGroupKey(r);
    const g = groups.get(key);
    if (g) g.push(r); else groups.set(key, [r]);
  }

  const out: CatalogProduct[] = [];
  for (const [key, lots] of groups) {
    const rep = lots[0];
    // A field the lots disagree on is left blank rather than showing one lot's value.
    const same = (k: (typeof SPEC)[number]) => {
      const vals = new Set(lots.map((l) => l[k] ?? null));
      return vals.size === 1 ? rep[k] : null;
    };
    const spec = Object.fromEntries(SPEC.map((k) => [k, same(k)])) as Pick<CatalogProduct, (typeof SPEC)[number]>;
    out.push({
      // Public keys are opaque but stable: a `line:<uuid>` singleton would
      // otherwise publish a line id.
      key: publicKey(key),
      category: rep.category,
      ...spec,
      part_number: rep.part_number ? groupPartLabel(key, rep.part_number, lots) : null,
      part_numbers: groupPartNumbers(lots),
      conditions: [...new Set(lots.map((l) => l.condition).filter((c): c is string => !!c))].sort(),
      qty: lots.reduce((n, l) => n + Number(l.avail), 0),
      ...photos(lots, photoUrl),
    });
  }
  out.sort((a, b) => a.category.localeCompare(b.category)
    || (a.brand ?? '').localeCompare(b.brand ?? '')
    || (a.part_number ?? '').localeCompare(b.part_number ?? ''));
  return out;
}

// The raster types the photo route decodes; anything else (a PDF, an SVG)
// never reaches the decoder. Uploads may declare a JPEG as image/jpg. A label
// scan records no MIME, so its key's extension stands in; Chrome on Windows
// saves JPEGs as .jfif.
const SERVED_PHOTO_MIME = ['image/jpeg', 'image/jpg', 'image/pjpeg', 'image/png', 'image/webp', 'image/gif'];
const SERVED_SCAN_KEY = String.raw`\.(jpe?g|jpe|jfif|png|webp|gif)$`;

// Tags and the test for a photo the route will serve: a stored object of a
// type it decodes. Shared with the photo lookup below so the catalog never
// lists a photo the route then refuses.
const PHOTO_SQL = {
  scan: (sql: SqlLike) => sql`'s' || ls.id::text`,
  photo: (sql: SqlLike) => sql`'p' || p.id::text`,
  scanStored: (sql: SqlLike) => sql`ls.delivery_url LIKE 'https://%' AND ls.cf_image_id NOT LIKE 'stub-%'
    AND ls.cf_image_id ~* ${SERVED_SCAN_KEY}`,
  photoStored: (sql: SqlLike) => sql`p.delivery_url LIKE 'https://%' AND p.storage_key NOT LIKE 'stub-%'
    AND lower(p.mime_type) = ANY(${SERVED_PHOTO_MIME}::text[])`,
};

function photos(lots: Row[], photoUrl: PhotoUrl): Pick<CatalogProduct, 'image' | 'images'> {
  const images = [...new Set(lots.flatMap((l) => l.images ?? []))].slice(0, MAX_IMAGES).map(photoUrl);
  return { image: images[0] ?? null, images };
}

const TAG = /^([sp])([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/**
 * The storage key behind a published photo tag, or null when the tag is
 * malformed, unknown, a stub, of a type the route doesn't decode, or no line
 * the catalog lists carries it any more.
 */
export async function findCatalogPhoto(sql: SqlLike, tag: string): Promise<string | null> {
  const m = TAG.exec(tag);
  if (!m) return null;
  const [kind, id] = [m[1], m[2]];
  const listed = sql`${catalogLineFilter(sql)} AND ${catalogLineAvail(sql)} > 0`;
  if (kind === 's') {
    const [row] = await sql<{ key: string }[]>`
      SELECT ls.cf_image_id AS key FROM label_scans ls
       WHERE ls.id = ${id} AND ${PHOTO_SQL.scanStored(sql)}
         AND EXISTS (SELECT 1 FROM order_lines l JOIN orders o ON o.id = l.order_id
                      WHERE l.scan_image_id = ls.cf_image_id AND ${listed})`;
    return row?.key ?? null;
  }
  const [row] = await sql<{ key: string }[]>`
    SELECT p.storage_key AS key FROM order_line_photos p
      JOIN order_lines l ON l.id = p.order_line_id
      JOIN orders o ON o.id = l.order_id
     WHERE p.id = ${id} AND ${PHOTO_SQL.photoStored(sql)} AND ${listed}`;
  return row?.key ?? null;
}

function publicKey(groupKey: string): string {
  return createHash('sha256').update(`catalog:${groupKey}`).digest('base64url').slice(0, 16);
}

/** A buyer-facing name for a product, for the lead and its alert. */
export function catalogLabel(p: CatalogProduct): string {
  return [p.category, p.brand, p.capacity, p.generation, p.speed, p.classification, p.rank,
    p.interface, p.form_factor, p.description].filter(Boolean).join(' ');
}
