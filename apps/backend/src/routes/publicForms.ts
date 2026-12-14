// Unauthenticated website forms, mounted under /api/public/ (CSRF-exempt, see
// csrf.ts):
//   POST /api/public/intake — the ram4cash.com sell form: a lot of RAM/SSD/CPU
//                             lines with label photos (JSON, or multipart
//                             when photos ride along).
//   POST /api/public/quote  — the recycleservers.com /contact quote form.
//
// Both only write a web_submissions row (plus photos) and tell managers, in
// the app and on Telegram (lib/webLeadAlert.ts). A
// sell lot becomes a Draft PO only when a manager converts it on the Web
// submissions page (routes/webSubmissions.ts), so nothing here touches orders.
//
// There is no credential: the forms are public by design. What stands between
// the internet and the database is the validation below, a per-IP budget, a
// honeypot, and the fact that nothing here reads back anything but the new
// submission's reference.

import { Hono, type MiddlewareHandler } from 'hono';
import { getDb, type SqlLike } from '../db';
import { log } from '../lib/log';
import { isEmail } from '../lib/email';
import { clipText } from '../lib/clipText';
import { nextHumanId } from '../lib/id-seq';
import { createRateLimiter } from '../lib/rate-limit';
import { clientIp, subscriberKey } from '../lib/clientIp';
import { notifyManagers } from '../lib/notify';
import { queueWebLeadAlert } from '../lib/webLeadAlert';
import { kickFbChatTelegram } from '../services/fbChatTelegram';
import { getUploadLimits, getWorkspaceSetting } from '../lib/settings';
import { ImageRejectedError, shrinkImageToFit } from '../lib/image-shrink';
import { deleteAttachments, uploadAttachment } from '../r2';
import type { Env } from '../types';
import type { CatalogOfferPayload } from './publicCatalog';

const publicForms = new Hono<{ Bindings: Env }>();

const MAX_LINES = 20;
const MAX_QTY = 9999;
const MAX_TEXT = 120;
const MAX_NOTES = 2000;
const PHOTOS_PER_LINE = 4;
const PHOTOS_PER_REQUEST = 20;
// Checked before any decoding. An anonymous photo bigger than this is not a
// phone picture, and buffering it costs memory before it is ever refused.
const PHOTO_RAW_MAX = 15 * 1024 * 1024;
// The file name is the sender's own text, stored as-is for display.
const STORED_FILENAME_MAX = 200;
// Five submissions a minute from one address is generous for a person and
// cheap for a script. One budget across both forms; per-process, the same
// trade-off /api/scan makes.
const rateLimited = createRateLimiter(60_000, 5);

// The per-minute limit slows one sender; this stops many. Both forms share one
// daily budget of submissions and of photo bytes (UTC day), counted in Postgres
// so it holds across instances. Workspace settings can raise either. One
// address also gets a daily share of its own, or a single sender pacing
// itself under the per-minute limit would close both forms for everyone.
const DEFAULT_DAILY_SUBMISSIONS = 300;
const DEFAULT_DAILY_BYTES = 2_000_000_000;
const DAILY_PER_ADDRESS = 20;

type BudgetReservation = { retryAfter: number } | { release: () => Promise<void> };

/**
 * Reserves one submission (and `incomingBytes` of photos) in today's budget,
 * or says how many seconds until it resets. `address` is the caller's
 * limiter key (an IPv6 /64, not the address), or null when the Worker did
 * not name the caller — then every request shares a Cloudflare address, and
 * a per-address share would be everyone's.
 *
 * Check and reservation are one step under an advisory lock, so two
 * requests at the last slot cannot both see room; the budget counts live
 * reservations beside the stored rows, so a request still decoding its
 * photos holds its place. The caller releases the reservation once the row
 * is stored or the request has failed.
 */
export async function reserveDailyBudget(
  sql: ReturnType<typeof getDb>, incomingBytes: number, address: string | null,
): Promise<BudgetReservation> {
  const [maxSubmissions, maxBytes] = await Promise.all([
    getWorkspaceSetting(sql, 'public_form_daily_submissions', DEFAULT_DAILY_SUBMISSIONS),
    getWorkspaceSetting(sql, 'public_form_daily_bytes', DEFAULT_DAILY_BYTES),
  ]);
  const reserved = await sql.begin(async (tx): Promise<number | null> => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('public-form-budget'))`;
    const [{ n, bytes, mine }] = await tx<{ n: number; bytes: string; mine: number }[]>`
      SELECT
        ((SELECT COUNT(*) FROM web_submissions
           WHERE honeypot IS NULL AND created_at >= date_trunc('day', NOW(), 'UTC'))
         + (SELECT COUNT(*) FROM public_form_reservations
             WHERE created_at > NOW() - INTERVAL '10 minutes'))::int AS n,
        ((SELECT COALESCE(SUM(size_bytes), 0) FROM web_submission_photos
           WHERE created_at >= date_trunc('day', NOW(), 'UTC'))
         + (SELECT COALESCE(SUM(bytes), 0) FROM public_form_reservations
             WHERE created_at > NOW() - INTERVAL '10 minutes'))::text AS bytes,
        ((SELECT COUNT(*) FROM web_submissions
           WHERE ${address}::text IS NOT NULL AND COALESCE(ip_key, ip) = ${address}::text
             AND honeypot IS NULL AND created_at >= date_trunc('day', NOW(), 'UTC'))
         + (SELECT COUNT(*) FROM public_form_reservations
             WHERE ${address}::text IS NOT NULL AND sender = ${address}::text
               AND created_at > NOW() - INTERVAL '10 minutes'))::int AS mine
    `;
    if (!(n < maxSubmissions && Number(bytes) + incomingBytes <= maxBytes
        && mine < DAILY_PER_ADDRESS)) return null;
    const [r] = await tx<{ id: number }[]>`
      INSERT INTO public_form_reservations (sender, bytes) VALUES (${address}, ${incomingBytes}) RETURNING id
    `;
    return r.id;
  });
  if (reserved === null) {
    const now = new Date();
    const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
    return { retryAfter: Math.max(1, Math.ceil((midnight - now.getTime()) / 1000)) };
  }
  return {
    release: async () => {
      await sql`DELETE FROM public_form_reservations WHERE id = ${reserved}`
        .catch((e) => log.warn('public form reservation release', e));
    },
  };
}

export const SELL_CATEGORIES = ['RAM', 'SSD', 'CPU'] as const;
export type SellCategory = (typeof SELL_CATEGORIES)[number];
export const WEB_CHANNEL_SOURCES = ['web', 'facebook', 'reddit'] as const;
type Source = (typeof WEB_CHANNEL_SOURCES)[number];
const HANDOFFS = ['ship', 'pickup'] as const;
export type Handoff = (typeof HANDOFFS)[number];
// The spec fields the sell form can send, all optional. Anything else is dropped.
export const FIELD_KEYS = [
  'classification', 'capacity', 'speed', 'rank', 'brand',
  'interface', 'form_factor', 'description', 'part_number',
] as const;
export type FieldKey = (typeof FIELD_KEYS)[number];

export type SellLine = { category: SellCategory; qty: number; fields: Partial<Record<FieldKey, string>> };
/** What web_submissions.payload holds for a sell lot. */
export type SellLotPayload = {
  email: string;
  notes: string | null;
  source: Source;
  handoff: Handoff;
  pickup_location: string | null;
  lines: SellLine[];
};

/** What web_submissions.payload holds for a quote request. */
export type QuotePayload = {
  customer_type: 'business' | 'individual';
  hardware: string[];
  quantity: string | null;
  condition: string | null;
  data_handling: string | null;
  pickup_method: string | null;
  origin_zip: string | null;
  timeline: string | null;
  name: string;
  company: string | null;
  email: string;
  phone: string | null;
  notes: string | null;
};

type Parsed<T> = { ok: T; trap: string | null } | { error: string; trap: string | null };

// Postgres refuses a NUL in text and an unpaired surrogate in jsonb; either
// would be a 500 (and an error-sink record) on an anonymous request.
const UNSTORABLE = /\0|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** True when any string anywhere in a parsed JSON body can't be stored. */
export function hasUnstorableText(v: unknown): boolean {
  const stack: unknown[] = [v];
  while (stack.length) {
    const x = stack.pop();
    if (typeof x === 'string') {
      if (UNSTORABLE.test(x)) return true;
    } else if (x && typeof x === 'object') {
      for (const [k, val] of Object.entries(x)) {
        if (UNSTORABLE.test(k)) return true;
        stack.push(val);
      }
    }
  }
  return false;
}

export const UNSTORABLE_ERROR = 'text contains characters that cannot be stored';

export function text(v: unknown, max = MAX_TEXT): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t ? clipText(t, max) : null;
}

export function email(v: unknown): string | null {
  const e = typeof v === 'string' ? v.trim().toLowerCase() : '';
  return e.length <= MAX_TEXT && isEmail(e) ? e : null;
}

// The forms carry one field no person sees. Filled, it is a bot, or a
// browser's autofill; the submission is kept as spam with what the field
// held. `website` is the name older site bundles send.
const TRAP_FIELDS = ['rs_hp', 'website'] as const;
const TRAP_MAX = 200;
// Kept for review, so a flood of them must not fill the table. Each address
// gets a small share of the day's cap, or one bot would use it up and a
// customer whose autofill filled the field would be dropped for the day.
const TRAPPED_DAILY_MAX = 50;
const TRAPPED_PER_ADDRESS = 3;

export function trapValue(b: Record<string, unknown>): string | null {
  for (const k of TRAP_FIELDS) {
    const v = text(b[k], TRAP_MAX);
    if (v) return v;
  }
  return null;
}

export function parseSellLot(raw: unknown): Parsed<SellLotPayload> {
  if (!raw || typeof raw !== 'object') return { error: 'payload must be an object', trap: null };
  const b = raw as Record<string, unknown>;
  const trap = trapValue(b);

  const mail = email(b.email);
  if (!mail) return { error: 'a valid PayPal email is required', trap };
  if (!Array.isArray(b.lines) || b.lines.length === 0) return { error: 'at least one line is required', trap };
  if (b.lines.length > MAX_LINES) return { error: `at most ${MAX_LINES} lines per submission`, trap };

  const lines: SellLine[] = [];
  for (let i = 0; i < b.lines.length; i++) {
    const l = b.lines[i] as Record<string, unknown> | null;
    if (!l || typeof l !== 'object') return { error: `line ${i + 1}: must be an object`, trap };
    if (!SELL_CATEGORIES.includes(l.category as SellCategory)) {
      return { error: `line ${i + 1}: category must be RAM, SSD, or CPU`, trap };
    }
    const qty = Number(l.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QTY) {
      return { error: `line ${i + 1}: qty must be a whole number between 1 and ${MAX_QTY}`, trap };
    }
    const src = (l.fields && typeof l.fields === 'object' ? l.fields : {}) as Record<string, unknown>;
    const fields: Partial<Record<FieldKey, string>> = {};
    for (const k of FIELD_KEYS) {
      const v = text(src[k]);
      if (v) fields[k] = v;
    }
    lines.push({ category: l.category as SellCategory, qty, fields });
  }

  // Optional with a default: a bundle cached from before the site asked how
  // the lot changes hands still posts.
  const handoff = HANDOFFS.includes(b.handoff as Handoff) ? (b.handoff as Handoff) : 'ship';
  const pickup = handoff === 'pickup' ? text(b.pickup_location, 40) : null;
  if (handoff === 'pickup' && !pickup) return { error: 'pick a pickup city', trap };

  return {
    ok: {
      email: mail,
      notes: text(b.notes, MAX_NOTES),
      source: WEB_CHANNEL_SOURCES.includes(b.source as Source) ? (b.source as Source) : 'web',
      handoff,
      pickup_location: pickup,
      lines,
    },
    trap,
  };
}

export function parseQuote(raw: unknown): Parsed<QuotePayload> {
  if (!raw || typeof raw !== 'object') return { error: 'body must be an object', trap: null };
  const b = raw as Record<string, unknown>;
  const trap = trapValue(b);

  const name = text(b.name);
  if (!name) return { error: 'name is required', trap };
  const mail = email(b.email);
  if (!mail) return { error: 'a valid email is required', trap };
  const customerType = b.customer_type === 'individual' ? 'individual' : 'business';
  const company = text(b.company);
  if (customerType === 'business' && !company) return { error: 'company is required for a business', trap };
  const phone = text(b.phone, 40);
  if (phone && !/^[\d\s()+\-.]{7,}$/.test(phone)) return { error: 'phone number looks invalid', trap };

  // The form sends the hardware picks as names; older builds sent one
  // comma-joined string.
  const hwRaw: unknown[] = Array.isArray(b.hardware)
    ? b.hardware
    : typeof b.hardware === 'string' ? b.hardware.split(',') : [];
  const hardware = hwRaw.map(h => text(h, 60)).filter((h): h is string => !!h).slice(0, 20);
  if (hardware.length === 0) return { error: 'pick at least one hardware type', trap };

  return {
    ok: {
      customer_type: customerType,
      hardware,
      quantity: text(b.quantity, 40),
      condition: text(b.condition, 40),
      data_handling: text(b.data_handling, 40),
      pickup_method: text(b.pickup_method, 40),
      origin_zip: text(b.origin_zip, 20),
      timeline: text(b.timeline, 40),
      name,
      company,
      email: mail,
      phone,
      notes: text(b.notes, MAX_NOTES),
    },
    trap,
  };
}

// The seller's photos, grouped by line index, from `photo-<line>-<n>` parts.
function collectPhotos(form: FormData, lineCount: number): File[][] | { error: string } {
  const byLine: File[][] = Array.from({ length: lineCount }, () => []);
  let total = 0;
  for (const [name, value] of form.entries()) {
    const m = /^photo-(\d+)-\d+$/.exec(name);
    if (!m || !(value instanceof File) || value.size === 0) continue;
    const idx = Number(m[1]);
    if (idx >= lineCount) return { error: `${name}: no such line` };
    if (byLine[idx].length >= PHOTOS_PER_LINE) return { error: `line ${idx + 1}: at most ${PHOTOS_PER_LINE} photos` };
    if (++total > PHOTOS_PER_REQUEST) return { error: `at most ${PHOTOS_PER_REQUEST} photos per submission` };
    byLine[idx].push(value);
  }
  return byLine;
}

// A line with neither a photo nor anything that identifies the part gives
// staff nothing to price — the form enforces the same rule client-side.
function unidentified(l: SellLine, photos: File[]): boolean {
  return photos.length === 0 && !l.fields.part_number && !l.fields.capacity && !l.fields.description;
}

export type HeaderReader = { req: { header(name: string): string | undefined } };

// The sender's limiter key, when the Worker vouched for the address.
export function namedSender(c: HeaderReader): string | null {
  return c.req.header('x-client-ip') ? clientIp((n) => c.req.header(n)).key : null;
}

// What a submission row stores: the address as received, and the key the
// daily share counts by. No address, no key — never the 'unknown' bucket.
export function storedAddress(c: HeaderReader): { ip: string | null; ipKey: string | null } {
  const ip = clientIp((n) => c.req.header(n));
  return { ip: ip.full, ipKey: ip.full === null ? null : ip.key };
}

// Scoped to the two form paths: this sub-app is mounted at /api/public, and a
// '*' here would also throttle the Shippo webhook.
const limit: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  const retryAfter = rateLimited(clientIp((n) => c.req.header(n)).key);
  if (retryAfter !== null) {
    c.header('Retry-After', String(retryAfter));
    return c.json({ error: 'too many submissions, try again shortly' }, 429);
  }
  return next();
};
publicForms.use('/intake', limit);
publicForms.use('/quote', limit);

// The answer a caught bot has always had. Still given to a trapped
// submission that is not kept: one that fails validation, or one past the
// day's cap or its sender's share of it.
export const TRAP_DROPPED = { ref: null } as const;

export type TrappedRow = {
  site: 'ram4cash' | 'recycleservers'; kind: 'sell_lot' | 'quote' | 'catalog_offer';
  email: string; notes: string | null; source: string | null;
  name: string | null; company: string | null; phone: string | null;
  payload: SellLotPayload | QuotePayload | CatalogOfferPayload;
};

/**
 * Keeps a trapped submission as spam: no photos, no notification, no
 * Telegram alert. Answers its ref, or null when today's cap, or the
 * sender's share of it, is used up. Trapped rows stay out of the daily
 * budget, so a bot cannot close the forms to customers; the cap here is
 * theirs alone, under the budget's lock. As with the budget, the share only
 * applies when the Worker named the sender.
 */
export async function storeTrapped(
  c: HeaderReader & { env: Env }, row: TrappedRow, trap: string,
): Promise<string | null> {
  const from = storedAddress(c);
  const address = namedSender(c);
  return getDb(c.env).begin(async (tx): Promise<string | null> => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('public-form-budget'))`;
    // At most the day's cap of rows. An IPv6 sender's share is its /56, or
    // one rotating through its /64s would fill the cap alone.
    const today = await tx<{ k: string | null }[]>`
      SELECT COALESCE(ip_key, ip) AS k FROM web_submissions
       WHERE honeypot IS NOT NULL AND created_at >= date_trunc('day', NOW(), 'UTC')`;
    const bucket = address === null ? null : subscriberKey(address);
    const mine = bucket === null ? 0 : today.filter((r) => r.k !== null && subscriberKey(r.k) === bucket).length;
    if (today.length >= TRAPPED_DAILY_MAX || mine >= TRAPPED_PER_ADDRESS) return null;
    const id = await nextHumanId(tx, 'WS', 'WS');
    await tx`
      INSERT INTO web_submissions
        (id, site, kind, status, name, company, email, phone, notes, source, payload, honeypot, ip, ip_key, user_agent)
      VALUES (${id}, ${row.site}, ${row.kind}, 'spam', ${row.name}, ${row.company}, ${row.email}, ${row.phone},
              ${row.notes}, ${row.source}, ${tx.json(row.payload as never)}, ${trap}, ${from.ip}, ${from.ipKey},
              ${text(c.req.header('user-agent'), 300)})
    `;
    return id;
  });
}

publicForms.post('/intake', async (c) => {
  // JSON for a photo-less lot, multipart when photos ride along.
  let raw: unknown;
  let form: FormData | null = null;
  const ctype = c.req.header('content-type') ?? '';
  if (ctype.startsWith('multipart/form-data')) {
    form = await c.req.formData().catch(() => null);
    if (!form) return c.json({ error: 'malformed multipart body' }, 400);
    const p = form.get('payload');
    if (typeof p !== 'string') return c.json({ error: 'payload field is required' }, 400);
    try { raw = JSON.parse(p); } catch { return c.json({ error: 'payload must be JSON' }, 400); }
  } else {
    raw = await c.req.json().catch(() => null);
    if (raw === null) return c.json({ error: 'JSON body required' }, 400);
  }
  if (hasUnstorableText(raw)) return c.json({ error: UNSTORABLE_ERROR }, 400);

  const parsed = parseSellLot(raw);
  if (parsed.trap !== null) {
    if ('error' in parsed) return c.json(TRAP_DROPPED, 200);
    // Its photos are never read from the form, and the photo-or-part-number
    // rule is skipped: it would only turn a kept row into a dropped one.
    const trapped = await storeTrapped(c, {
      site: 'ram4cash', kind: 'sell_lot', email: parsed.ok.email, notes: parsed.ok.notes,
      source: parsed.ok.source, name: null, company: null, phone: null, payload: parsed.ok,
    }, parsed.trap);
    if (!trapped) return c.json(TRAP_DROPPED, 200);
    // The answer a kept lot gets, so the sender cannot tell it was caught.
    const trappedUnits = parsed.ok.lines.reduce((n, l) => n + l.qty, 0);
    return c.json({ ref: trapped, lines: parsed.ok.lines.length, units: trappedUnits }, 201);
  }
  if ('error' in parsed) return c.json({ error: parsed.error }, 400);
  const payload = parsed.ok;

  const photos = form ? collectPhotos(form, payload.lines.length) : payload.lines.map(() => []);
  if ('error' in photos) return c.json({ error: photos.error }, 400);
  for (let i = 0; i < payload.lines.length; i++) {
    if (unidentified(payload.lines[i], photos[i])) {
      return c.json({ error: `line ${i + 1}: add a photo or at least a part number / capacity` }, 400);
    }
  }

  // Same gate as the line-photo route: images only, shrunk to the workspace
  // cap. Uploads happen before the transaction so a failed INSERT can still
  // clean up what reached the bucket.
  const sql = getDb(c.env);
  const { maxBytes, allowedMime } = await getUploadLimits(sql);
  // In stored bytes, like the budget's own total: a photo is kept at most at
  // the upload cap (shrunk to fit, or refused), so a raw phone picture counts
  // for what it can cost, not for the size it arrived at. Still worked out
  // before anything is decoded.
  const incoming = photos.flat().reduce((n, f) => n + Math.min(f.size, maxBytes), 0);
  const budget = await reserveDailyBudget(sql, incoming, namedSender(c));
  if ('retryAfter' in budget) {
    c.header('Retry-After', String(budget.retryAfter));
    return c.json({ error: 'we are not taking more submissions today; try again tomorrow' }, 429);
  }
  const uploaded: { line: number; pos: number; file: File; storageKey: string; deliveryUrl: string }[] = [];
  // Every failure path: the objects go, and the reservation with them.
  const cleanup = async () => {
    await deleteAttachments(c.env, uploaded.map(u => u.storageKey))
      .catch(e => log.warn('intake photo cleanup', e));
    await budget.release();
  };
  const batch = `web-submissions/${new Date().toISOString().slice(0, 7).replace('-', '')}/${crypto.randomUUID()}`;
  for (let i = 0; i < photos.length; i++) {
    for (let n = 0; n < photos[i].length; n++) {
      const file = photos[i][n];
      if (!file.type || !file.type.startsWith('image/') || !allowedMime.has(file.type)) {
        await cleanup();
        return c.json({ error: `unsupported file type: ${file.type || 'unknown'}` }, 415);
      }
      if (file.size > PHOTO_RAW_MAX) {
        await cleanup();
        return c.json({ error: `photo too large (max ${PHOTO_RAW_MAX} bytes)` }, 413);
      }
      let fitted: File;
      try {
        fitted = await shrinkImageToFit(file, maxBytes, { strict: true });
      } catch (e) {
        await cleanup();
        if (e instanceof ImageRejectedError && e.reason === 'busy') {
          c.header('Retry-After', '30');
          return c.json({ error: 'too many photos being processed; try again shortly' }, 503);
        }
        return c.json({ error: 'photo could not be processed' }, 400);
      }
      if (fitted.size > maxBytes) {
        await cleanup();
        return c.json({ error: `photo too large (max ${maxBytes} bytes)` }, 413);
      }
      const r = await uploadAttachment(c.env, fitted, batch)
        .catch(e => { log.error('intake photo upload', e); return null; });
      if (!r) {
        await cleanup();
        return c.json({ error: 'upload failed' }, 502);
      }
      uploaded.push({ line: i, pos: n, file: fitted, storageKey: r.storageKey, deliveryUrl: r.deliveryUrl });
    }
  }

  const units = payload.lines.reduce((n, l) => n + l.qty, 0);
  let ref: string;
  try {
    ref = await sql.begin(async (tx) => {
      const id = await nextHumanId(tx, 'WS', 'WS');
      const from = storedAddress(c);
      await tx`
        INSERT INTO web_submissions (id, site, kind, email, notes, source, payload, ip, ip_key, user_agent)
        VALUES (${id}, 'ram4cash', 'sell_lot', ${payload.email}, ${payload.notes}, ${payload.source},
                ${tx.json(payload as never)}, ${from.ip}, ${from.ipKey},
                ${text(c.req.header('user-agent'), 300)})
      `;
      for (const u of uploaded) {
        await tx`
          INSERT INTO web_submission_photos
            (submission_id, line_index, filename, size_bytes, mime_type, storage_key, delivery_url, position)
          VALUES (${id}, ${u.line}, ${clipText(u.file.name.replace(/\0/g, '') || 'photo.jpg', STORED_FILENAME_MAX)}, ${u.file.size},
                  ${u.file.type || 'image/jpeg'}, ${u.storageKey}, ${u.deliveryUrl}, ${u.pos})
        `;
      }
      await notifyManagers(tx, {
        kind: 'web_submission',
        tone: 'pos',
        icon: 'mail',
        title: `New sell request ${id} · ram4cash.com`,
        body: `${payload.lines.length} line${payload.lines.length === 1 ? '' : 's'} · ${units} unit${units === 1 ? '' : 's'} · ${payload.email}`,
      });
      await queueWebLeadAlert(tx, { kind: 'sell_lot', ref: id, payload, photos: uploaded.length });
      return id;
    });
  } catch (e) {
    await cleanup();
    throw e;
  }
  // Stored, so the row itself now counts; the reservation has done its job.
  await budget.release();
  kickFbChatTelegram();

  return c.json({ ref, lines: payload.lines.length, units }, 201);
});

publicForms.post('/quote', async (c) => {
  const raw = await c.req.json().catch(() => null);
  if (raw === null) return c.json({ error: 'JSON body required' }, 400);
  if (hasUnstorableText(raw)) return c.json({ error: UNSTORABLE_ERROR }, 400);
  const parsed = parseQuote(raw);
  if (parsed.trap !== null) {
    if ('error' in parsed) return c.json(TRAP_DROPPED, 200);
    const trapped = await storeTrapped(c, {
      site: 'recycleservers', kind: 'quote', email: parsed.ok.email, notes: parsed.ok.notes, source: null,
      name: parsed.ok.name, company: parsed.ok.company, phone: parsed.ok.phone, payload: parsed.ok,
    }, parsed.trap);
    return trapped ? c.json({ ref: trapped }, 201) : c.json(TRAP_DROPPED, 200);
  }
  if ('error' in parsed) return c.json({ error: parsed.error }, 400);
  const q = parsed.ok;

  const sql = getDb(c.env);
  const budget = await reserveDailyBudget(sql, 0, namedSender(c));
  if ('retryAfter' in budget) {
    c.header('Retry-After', String(budget.retryAfter));
    return c.json({ error: 'we are not taking more submissions today; try again tomorrow' }, 429);
  }
  let ref: string;
  try {
    ref = await sql.begin(async (tx) => {
    const id = await nextHumanId(tx, 'WS', 'WS');
    const from = storedAddress(c);
    await tx`
      INSERT INTO web_submissions (id, site, kind, name, company, email, phone, notes, payload, ip, ip_key, user_agent)
      VALUES (${id}, 'recycleservers', 'quote', ${q.name}, ${q.company}, ${q.email}, ${q.phone},
              ${q.notes}, ${tx.json(q as never)}, ${from.ip}, ${from.ipKey},
              ${text(c.req.header('user-agent'), 300)})
    `;
    await notifyManagers(tx, {
      kind: 'web_submission',
      tone: 'pos',
      icon: 'mail',
      title: `New quote request ${id} · recycleservers.com`,
      body: `${q.name}${q.company ? ` (${q.company})` : ''} · ${q.hardware.join(', ')}`,
    });
    await queueWebLeadAlert(tx, { kind: 'quote', ref: id, payload: q });
    return id;
  });
  } finally {
    await budget.release();
  }
  kickFbChatTelegram();
  return c.json({ ref }, 201);
});

export default publicForms;
