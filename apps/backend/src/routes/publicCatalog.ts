// The public buyer catalog, mounted under /api/public/catalog (CSRF-exempt,
// no session):
//   GET  /:token        — what we have free to sell (lib/publicCatalog.ts)
//   POST /:token/offer  — a buyer's cart and contact details
//
// The token is the one shareable link a manager copies from Inventory
// (lib/catalogLink.ts); a wrong, old or switched-off token is a plain 404.
// An offer is stored as a web submission (kind catalog_offer), so it lands in
// Leads ▸ Website and on Telegram like the website's own forms, and shares
// their per-address and daily budgets. A buyer reads back nothing but the
// new reference: there is no "my offers", so no buyer sees another's.

import { Hono, type MiddlewareHandler } from 'hono';
import { getDb, type SqlLike } from '../db';
import { nextHumanId } from '../lib/id-seq';
import { createRateLimiter } from '../lib/rate-limit';
import { clientIp } from '../lib/clientIp';
import { notifyManagers } from '../lib/notify';
import { queueWebLeadAlert } from '../lib/webLeadAlert';
import { catalogTokenValid } from '../lib/catalogLink';
import { catalogLabel, loadPublicCatalog } from '../lib/publicCatalog';
import { kickFbChatTelegram } from '../services/fbChatTelegram';
import {
  TRAP_DROPPED, UNSTORABLE_ERROR, email, hasUnstorableText, namedSender, reserveDailyBudget,
  storeTrapped, storedAddress, text, trapValue,
} from './publicForms';
import type { Env } from '../types';

const MAX_LINES = 50;
const MAX_QTY = 9999;
const MAX_PRICE = 10_000_000;
const MAX_NOTES = 2000;

export type CatalogOfferLine = {
  key: string;
  label: string;
  part_number: string | null;
  category: string;
  qty: number;
  // What the buyer would pay per unit, USD; null when they left it to us.
  target_price: number | null;
};

/** What web_submissions.payload holds for a catalog offer. */
export type CatalogOfferPayload = {
  name: string;
  company: string | null;
  email: string;
  phone: string | null;
  notes: string | null;
  lines: CatalogOfferLine[];
};

type OfferInput = Omit<CatalogOfferPayload, 'lines'> & {
  lines: { key: string; qty: number; target_price: number | null }[];
};

type Parsed = { ok: OfferInput; trap: string | null } | { error: string; trap: string | null };

export function parseOffer(raw: unknown): Parsed {
  if (!raw || typeof raw !== 'object') return { error: 'body must be an object', trap: null };
  const b = raw as Record<string, unknown>;
  const trap = trapValue(b);

  const name = text(b.name);
  if (!name) return { error: 'name is required', trap };
  const mail = email(b.email);
  if (!mail) return { error: 'a valid email is required', trap };
  const phone = text(b.phone, 40);
  if (phone && !/^[\d\s()+\-.]{7,}$/.test(phone)) return { error: 'phone number looks invalid', trap };
  if (!Array.isArray(b.lines) || b.lines.length === 0) return { error: 'add at least one item', trap };
  if (b.lines.length > MAX_LINES) return { error: `at most ${MAX_LINES} items per offer`, trap };

  // The same product twice in one cart is one line with both quantities.
  const byKey = new Map<string, { key: string; qty: number; target_price: number | null }>();
  for (let i = 0; i < b.lines.length; i++) {
    const l = b.lines[i] as Record<string, unknown> | null;
    if (!l || typeof l !== 'object' || typeof l.key !== 'string' || !/^[\w-]{1,32}$/.test(l.key)) {
      return { error: `item ${i + 1}: unknown item`, trap };
    }
    const qty = Number(l.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QTY) {
      return { error: `item ${i + 1}: qty must be a whole number between 1 and ${MAX_QTY}`, trap };
    }
    let price: number | null = null;
    if (l.target_price !== undefined && l.target_price !== null && l.target_price !== '') {
      price = Number(l.target_price);
      if (!Number.isFinite(price) || price < 0 || price > MAX_PRICE) {
        return { error: `item ${i + 1}: target price must be between 0 and ${MAX_PRICE}`, trap };
      }
      price = Math.round(price * 100) / 100;
    }
    const prev = byKey.get(l.key);
    if (prev) {
      prev.qty += qty;
      prev.target_price = price ?? prev.target_price;
    } else {
      byKey.set(l.key, { key: l.key, qty, target_price: price });
    }
  }

  return {
    ok: {
      name, company: text(b.company), email: mail, phone,
      notes: text(b.notes, MAX_NOTES), lines: [...byKey.values()],
    },
    trap,
  };
}

const publicCatalog = new Hono<{ Bindings: Env }>();

// Browsing is cheap and a person pages around; a script scraping the list
// every second is not.
const browseLimited = createRateLimiter(60_000, 60);
const offerLimited = createRateLimiter(60_000, 5);

function limiter(check: (key: string) => number | null, message: string): MiddlewareHandler<{ Bindings: Env }> {
  return async (c, next) => {
    const retryAfter = check(clientIp((n) => c.req.header(n)).key);
    if (retryAfter !== null) {
      c.header('Retry-After', String(retryAfter));
      return c.json({ error: message }, 429);
    }
    return next();
  };
}

const NOT_FOUND = { error: 'This catalog link is no longer active.' } as const;

publicCatalog.get('/:token', limiter(browseLimited, 'too many requests, try again shortly'), async (c) => {
  const sql = getDb(c.env);
  c.header('Cache-Control', 'no-store');
  if (!(await catalogTokenValid(sql, c.req.param('token')))) return c.json(NOT_FOUND, 404);
  return c.json({ products: await loadPublicCatalog(sql) });
});

publicCatalog.post('/:token/offer', limiter(offerLimited, 'too many submissions, try again shortly'), async (c) => {
  const sql = getDb(c.env);
  if (!(await catalogTokenValid(sql, c.req.param('token')))) return c.json(NOT_FOUND, 404);
  const raw = await c.req.json().catch(() => null);
  if (raw === null) return c.json({ error: 'JSON body required' }, 400);
  if (hasUnstorableText(raw)) return c.json({ error: UNSTORABLE_ERROR }, 400);
  const parsed = parseOffer(raw);
  if ('error' in parsed && parsed.trap === null) return c.json({ error: parsed.error }, 400);
  if ('error' in parsed) return c.json(TRAP_DROPPED, 200);

  // Checked against what is free now, not what the page showed: stock moves.
  const products = new Map((await loadPublicCatalog(sql)).map((p) => [p.key, p]));
  const unavailable = parsed.ok.lines
    .filter((l) => (products.get(l.key)?.qty ?? 0) < l.qty)
    .map((l) => ({ key: l.key, available: products.get(l.key)?.qty ?? 0 }));
  if (unavailable.length > 0) {
    return c.json({ error: 'some items are no longer available in that quantity', unavailable }, 409);
  }
  const payload: CatalogOfferPayload = {
    ...parsed.ok,
    lines: parsed.ok.lines.map((l) => {
      const p = products.get(l.key)!;
      return { ...l, label: catalogLabel(p), part_number: p.part_number, category: p.category };
    }),
  };

  if (parsed.trap !== null) {
    const trapped = await storeTrapped(c, {
      site: 'recycleservers', kind: 'catalog_offer', email: payload.email, notes: payload.notes, source: null,
      name: payload.name, company: payload.company, phone: payload.phone, payload,
    }, parsed.trap);
    return trapped ? c.json({ ref: trapped }, 201) : c.json(TRAP_DROPPED, 200);
  }

  const budget = await reserveDailyBudget(sql, 0, namedSender(c));
  if ('retryAfter' in budget) {
    c.header('Retry-After', String(budget.retryAfter));
    return c.json({ error: 'we are not taking more offers today; try again tomorrow' }, 429);
  }
  const units = payload.lines.reduce((n, l) => n + l.qty, 0);
  let ref: string;
  try {
    ref = await sql.begin(async (tx) => {
      const id = await nextHumanId(tx, 'WS', 'WS');
      const from = storedAddress(c);
      const customer = await fileCustomer(tx, payload, id);
      await tx`
        INSERT INTO web_submissions (id, site, kind, name, company, email, phone, notes, source, payload, ip, ip_key, user_agent, customer_id)
        VALUES (${id}, 'recycleservers', 'catalog_offer', ${payload.name}, ${payload.company}, ${payload.email},
                ${payload.phone}, ${payload.notes}, NULL, ${tx.json(payload as never)}, ${from.ip}, ${from.ipKey},
                ${text(c.req.header('user-agent'), 300)}, ${customer.id})
      `;
      await notifyManagers(tx, {
        kind: 'web_submission',
        tone: 'pos',
        icon: 'mail',
        title: `New inventory offer ${id} · catalog`,
        body: `${payload.name}${payload.company ? ` (${payload.company})` : ''} · ${payload.lines.length} item${payload.lines.length === 1 ? '' : 's'} · ${units} unit${units === 1 ? '' : 's'}`,
      });
      await queueWebLeadAlert(tx, { kind: 'catalog_offer', ref: id, payload, customer });
      return id;
    });
  } finally {
    await budget.release();
  }
  kickFbChatTelegram();
  return c.json({ ref }, 201);
});

// Every buyer who sends an offer is a Customer, the record a sell order is
// made out to. A returning email links to the customer already on file,
// whatever its name, notes or tags say now; staff curate those. The lock keeps
// two offers sent at once from filing the same buyer twice.
async function fileCustomer(tx: SqlLike, o: CatalogOfferPayload, ref: string): Promise<OfferCustomer> {
  const email = o.email.toLowerCase();
  await tx`SELECT pg_advisory_xact_lock(hashtext(${'catalog-customer:' + email}))`;
  const [found] = await tx<{ id: string; name: string }[]>`
    SELECT id, name FROM customers WHERE lower(contact_email) = ${email}
     ORDER BY active DESC, created_at LIMIT 1`;
  if (found) return { ...found, created: false };
  const [made] = await tx<{ id: string; name: string }[]>`
    INSERT INTO customers (name, contact_name, contact_email, contact_phone, tags, notes)
    VALUES (${o.company ?? o.name}, ${o.name}, ${o.email}, ${o.phone}, ${['New']},
            ${`Sent buyer catalog offer ${ref}.`})
    RETURNING id, name`;
  return { ...made, created: true };
}

export type OfferCustomer = { id: string; name: string; created: boolean };

export default publicCatalog;
