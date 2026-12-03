import { createHash } from 'node:crypto';
import type { SqlLike } from '../db';
import { canonPartCol } from './part-number';
import { log } from './log';
import { committedQtySql, sellableLineStatuses } from './sellCommitment';
import { groupPartLabel, productGroupKey } from './productGroup';

// What the public buyer catalog shows: stock we hold and nobody has claimed.
// Received lines only (no In Transit, Sold or archived), less what a committed
// sell order (Shipped, Awaiting payment) or an active eBay listing holds — the
// ERP's own reservation rule. Drafts and Packing orders reserve nothing here
// either: the desk writes Drafts that name most of the stock, and counting
// them hid two thirds of it from buyers. Products fold the way the grouped
// Inventory view folds them.
//
// The shape is an allowlist. Cost, sell price, PO, warehouse, people and line
// ids never leave this module.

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

export async function loadPublicCatalog(sql: SqlLike): Promise<CatalogProduct[]> {
  const rows = (await sql`
    SELECT * FROM (
      SELECT l.id, l.category, l.part_number, ${canonPartCol(sql, sql`l.part_number`)} AS canon,
             l.brand, l.capacity, l.generation, l.type, l.classification, l.rank, l.speed,
             l.interface, l.form_factor, l.description, l.condition,
             l.qty - ${committedQtySql(sql, sql`l.id`)} AS avail,
             img.images, l.created_at
        FROM order_lines l
        JOIN orders o ON o.id = l.order_id
        -- The label scan first, then the goods photos in strip order. Only
        -- served URLs: dev and tests store 'stub-…' placeholders.
        LEFT JOIN LATERAL (
          SELECT array_agg(u.url ORDER BY u.rank, u.pos) AS images FROM (
            (SELECT ls.delivery_url AS url, 0 AS rank, 0 AS pos FROM label_scans ls
              WHERE ls.cf_image_id = l.scan_image_id AND ls.delivery_url LIKE 'https://%'
              ORDER BY ls.created_at ASC LIMIT 1)
            UNION ALL
            (SELECT p.delivery_url, 1, p.position FROM order_line_photos p
              WHERE p.order_line_id = l.id AND p.delivery_url LIKE 'https://%'
              ORDER BY p.position LIMIT ${MAX_IMAGES})
          ) u
        ) img ON TRUE
       WHERE l.status = ANY(${sellableLineStatuses()}::text[])
         AND o.archived_at IS NULL
         AND l.qty > 0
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
      conditions: [...new Set(lots.map((l) => l.condition).filter((c): c is string => !!c))].sort(),
      qty: lots.reduce((n, l) => n + Number(l.avail), 0),
      ...photos(lots),
    });
  }
  out.sort((a, b) => a.category.localeCompare(b.category)
    || (a.brand ?? '').localeCompare(b.brand ?? '')
    || (a.part_number ?? '').localeCompare(b.part_number ?? ''));
  return out;
}

function photos(lots: Row[]): Pick<CatalogProduct, 'image' | 'images'> {
  const images = [...new Set(lots.flatMap((l) => l.images ?? []))].slice(0, MAX_IMAGES);
  return { image: images[0] ?? null, images };
}

function publicKey(groupKey: string): string {
  return createHash('sha256').update(`catalog:${groupKey}`).digest('base64url').slice(0, 16);
}

/** A buyer-facing name for a product, for the lead and its alert. */
export function catalogLabel(p: CatalogProduct): string {
  return [p.category, p.brand, p.capacity, p.generation, p.speed, p.classification, p.rank,
    p.interface, p.form_factor, p.description].filter(Boolean).join(' ');
}
