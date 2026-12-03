import { describe, it, expect, beforeEach } from 'vitest';
import { resetDb, getTestDb } from './helpers/db';
import { api } from './helpers/app';
import { loginAs, ALEX, MARCUS } from './helpers/auth';
import { createSellOrderOn } from './helpers/fixtures';
import { freeSellableLine } from './helpers/inventory';

// The limiters are module state shared by the whole file, so each request
// speaks from its own address unless a test means to repeat one.
let ipSeq = 0;
const ip = () => `198.51.100.${++ipSeq % 250}`;

type Product = { key: string; category: string; qty: number; part_number: string | null } & Record<string, unknown>;
type Link = { enabled: boolean; token: string };

const pub = <T>(method: string, path: string, body?: unknown, h: Record<string, string> = {}) =>
  api<T>(method, path, { body, headers: { 'X-Forwarded-For': ip(), 'X-Requested-By': '', ...h } });

async function link(): Promise<Link> {
  const mgr = (await loginAs(ALEX)).token;
  const r = await api<Link>('GET', '/api/catalog-link', { token: mgr });
  expect(r.status).toBe(200);
  return r.body;
}

async function catalog(token: string): Promise<Product[]> {
  const r = await pub<{ products: Product[] }>('GET', `/api/public/catalog/${token}`);
  expect(r.status).toBe(200);
  return r.body.products;
}

const units = (ps: Product[]) => ps.reduce((n, p) => n + p.qty, 0);

const buyer = { name: 'Pat Buyer', company: 'Rack Co', email: 'Pat@Rack.example', phone: '303-555-0199', notes: 'Can pick up' };

describe('catalog link', () => {
  beforeEach(async () => { await resetDb(); });

  it('is minted on first ask, stays the same, and is manager-only', async () => {
    const a = await link();
    expect(a.enabled).toBe(true);
    expect(a.token.length).toBeGreaterThan(16);
    expect((await link()).token).toBe(a.token);
    const purchaser = (await loginAs(MARCUS)).token;
    expect((await api('GET', '/api/catalog-link', { token: purchaser })).status).toBe(403);
    expect((await api('GET', '/api/catalog-link')).status).toBe(401);
  });

  it('cannot be written through PATCH /api/workspace', async () => {
    const mgr = (await loginAs(ALEX)).token;
    const r = await api('PATCH', '/api/workspace', { token: mgr, body: { public_catalog: { enabled: true, token: 'mine' } } });
    expect(r.status).toBe(400);
  });

  it('answers 404 for an unknown, switched-off or replaced token', async () => {
    const mgr = (await loginAs(ALEX)).token;
    const { token } = await link();
    expect((await pub('GET', '/api/public/catalog/not-a-token')).status).toBe(404);

    await api('PATCH', '/api/catalog-link', { token: mgr, body: { enabled: false } });
    expect((await pub('GET', `/api/public/catalog/${token}`)).status).toBe(404);
    await api('PATCH', '/api/catalog-link', { token: mgr, body: { enabled: true } });
    expect((await pub('GET', `/api/public/catalog/${token}`)).status).toBe(200);

    const rotated = await api<Link>('POST', '/api/catalog-link/rotate', { token: mgr });
    expect(rotated.body.token).not.toBe(token);
    expect((await pub('GET', `/api/public/catalog/${token}`)).status).toBe(404);
    expect((await pub('GET', `/api/public/catalog/${rotated.body.token}`)).status).toBe(200);
  });
});

describe('GET /api/public/catalog/:token', () => {
  beforeEach(async () => { await resetDb(); });

  it('shows stock with no cost, price, PO, warehouse or people', async () => {
    const { token } = await link();
    const products = await catalog(token);
    expect(products.length).toBeGreaterThan(0);
    const allowed = new Set(['key', 'category', 'brand', 'capacity', 'generation', 'type', 'classification',
      'rank', 'speed', 'interface', 'form_factor', 'description', 'part_number', 'conditions', 'qty', 'image', 'images']);
    for (const p of products) {
      for (const k of Object.keys(p)) expect(allowed.has(k), k).toBe(true);
      expect(p.qty).toBeGreaterThan(0);
      expect(p.key).not.toMatch(/^line:/);
    }
  });

  it('takes off what a committed sell order holds, and nothing for a Draft', async () => {
    const mgr = (await loginAs(ALEX)).token;
    const { token } = await link();
    const before = units(await catalog(token));
    const line = await freeSellableLine(mgr, 2);
    const so = await createSellOrderOn(mgr, line.id, 'X', 2);
    expect(units(await catalog(token))).toBe(before);
    const moved = await api('POST', `/api/sell-orders/${so}/status`, { token: mgr, body: { to: 'Awaiting payment', note: 'a' } });
    expect(moved.status).toBe(200);
    expect(units(await catalog(token))).toBe(before - 2);
  });

  it('lists the label scan, then the goods photos, as served URLs only', async () => {
    const mgr = (await loginAs(ALEX)).token;
    const sql = getTestDb();
    const { token } = await link();
    const line = await freeSellableLine(mgr, 1);
    const scan = 'https://static.example/label-scans/one-label.jpg';
    const [ls] = await sql<{ cf_image_id: string }[]>`
      INSERT INTO label_scans (user_id, cf_image_id, delivery_url, category)
      SELECT id, 'label-scans/one-label.jpg', ${scan}, 'RAM' FROM users WHERE email = ${ALEX} RETURNING cf_image_id`;
    await sql`UPDATE order_lines SET scan_image_id = ${ls.cf_image_id} WHERE id = ${line.id}`;
    for (const [pos, url] of [[1, 'https://static.example/p/b.jpg'], [0, 'https://static.example/p/a.jpg'], [2, 'stub-c']] as const) {
      await sql`
        INSERT INTO order_line_photos (order_line_id, order_id, filename, size_bytes, mime_type, storage_key, delivery_url, position)
        SELECT id, order_id, 'x.jpg', 1, 'image/jpeg', ${'k' + pos}, ${url}, ${pos} FROM order_lines WHERE id = ${line.id}`;
    }
    const p = (await catalog(token)).find((x) => (x.images as string[]).includes(scan))!;
    expect(p).toBeDefined();
    const mine = (p.images as string[]).filter((u) => u.startsWith('https://static.example/'));
    expect(mine).toEqual([scan, 'https://static.example/p/a.jpg', 'https://static.example/p/b.jpg']);
    expect(p.images as string[]).not.toContain('stub-c');
    expect((p.images as string[]).length).toBeLessThanOrEqual(6);
    expect(p.image).toBe((p.images as string[])[0]);
  });

  it('leaves out lines not yet received and archived POs', async () => {
    const mgr = (await loginAs(ALEX)).token;
    const sql = getTestDb();
    const { token } = await link();
    const before = units(await catalog(token));
    const line = await freeSellableLine(mgr, 1);
    await sql`UPDATE order_lines SET status = 'In Transit' WHERE id = ${line.id}`;
    expect(units(await catalog(token))).toBe(before - line.qty);
    await sql`UPDATE order_lines SET status = 'Reviewing' WHERE id = ${line.id}`;
    await sql`UPDATE orders SET archived_at = NOW() WHERE id = (SELECT order_id FROM order_lines WHERE id = ${line.id})`;
    expect(units(await catalog(token))).toBeLessThanOrEqual(before - line.qty);
  });
});

describe('POST /api/public/catalog/:token/offer', () => {
  beforeEach(async () => { await resetDb(); });

  it('stores the offer as a lead with its items and queues a Telegram alert', async () => {
    const sql = getTestDb();
    const { token } = await link();
    const [a, b] = await catalog(token);
    const r = await pub<{ ref: string }>('POST', `/api/public/catalog/${token}/offer`, {
      ...buyer,
      lines: [{ key: a.key, qty: 1, target_price: 12.5 }, { key: b.key, qty: 1 }],
    });
    expect(r.status).toBe(201);
    expect(r.body.ref).toMatch(/^WS-/);

    const [row] = await sql<{ site: string; kind: string; status: string; name: string; email: string; payload: any }[]>`
      SELECT site, kind, status, name, email, payload FROM web_submissions WHERE id = ${r.body.ref}`;
    expect(row).toMatchObject({ site: 'recycleservers', kind: 'catalog_offer', status: 'new', name: 'Pat Buyer', email: 'pat@rack.example' });
    expect(row.payload.lines).toHaveLength(2);
    expect(row.payload.lines[0]).toMatchObject({ key: a.key, qty: 1, target_price: 12.5, category: a.category });
    expect(row.payload.lines[1].target_price).toBeNull();

    const [ev] = await sql<{ alert: string }[]>`
      SELECT alert FROM fb_chat_events WHERE kind = 'web_lead' AND detail->>'submission_id' = ${r.body.ref}`;
    expect(ev.alert).toContain('New inventory offer');
    expect(ev.alert).toContain('Pat Buyer (Rack Co)');
    expect(ev.alert).toContain('@ $12.50');

    // Managers see it in Leads ▸ Website.
    const mgr = (await loginAs(ALEX)).token;
    const list = await api<{ items: { id: string; kind: string }[] }>('GET', '/api/web-submissions', { token: mgr });
    expect(list.body.items.find((i) => i.id === r.body.ref)?.kind).toBe('catalog_offer');
  });

  it('files the buyer as a Customer, and a returning email links the same one', async () => {
    const sql = getTestDb();
    const { token } = await link();
    const [a] = await catalog(token);
    const send = (extra: Record<string, unknown>) => pub<{ ref: string }>(
      'POST', `/api/public/catalog/${token}/offer`, { ...buyer, ...extra, lines: [{ key: a.key, qty: 1 }] });

    const first = await send({});
    expect(first.status).toBe(201);
    const [c] = await sql<{ id: string; name: string; contact_name: string; contact_email: string; contact_phone: string; tags: string[]; notes: string }[]>`
      SELECT cu.id, cu.name, cu.contact_name, cu.contact_email, cu.contact_phone, cu.tags, cu.notes
        FROM web_submissions w JOIN customers cu ON cu.id = w.customer_id WHERE w.id = ${first.body.ref}`;
    expect(c).toMatchObject({ name: 'Rack Co', contact_name: 'Pat Buyer', contact_email: 'pat@rack.example', contact_phone: '303-555-0199', tags: ['New'] });
    expect(c.notes).toContain(first.body.ref);
    const [ev] = await sql<{ alert: string }[]>`SELECT alert FROM fb_chat_events WHERE detail->>'submission_id' = ${first.body.ref}`;
    expect(ev.alert).toContain('Customer: Rack Co (new)');

    // Staff rename the customer; a second offer, email in another case, keeps it.
    await sql`UPDATE customers SET name = 'Rack Company LLC', notes = 'net 30' WHERE id = ${c.id}`;
    const second = await send({ email: 'PAT@rack.EXAMPLE', company: undefined });
    expect(second.status).toBe(201);
    const [w2] = await sql<{ customer_id: string }[]>`SELECT customer_id FROM web_submissions WHERE id = ${second.body.ref}`;
    expect(w2.customer_id).toBe(c.id);
    const n = await sql`SELECT 1 FROM customers WHERE lower(contact_email) = 'pat@rack.example'`;
    expect(n).toHaveLength(1);
    const [kept] = await sql<{ name: string; notes: string }[]>`SELECT name, notes FROM customers WHERE id = ${c.id}`;
    expect(kept).toEqual({ name: 'Rack Company LLC', notes: 'net 30' });

    // Leads ▸ Website names the customer.
    const mgr = (await loginAs(ALEX)).token;
    const one = await api<{ submission: { customer: { id: string; name: string } | null } }>(
      'GET', `/api/web-submissions/${second.body.ref}`, { token: mgr });
    expect(one.body.submission.customer).toEqual({ id: c.id, name: 'Rack Company LLC' });
  });

  it('names a buyer with no company by their own name', async () => {
    const sql = getTestDb();
    const { token } = await link();
    const [a] = await catalog(token);
    const r = await pub<{ ref: string }>('POST', `/api/public/catalog/${token}/offer`,
      { name: 'Sam Solo', email: 'sam@solo.example', lines: [{ key: a.key, qty: 1 }] });
    const [c] = await sql<{ name: string }[]>`
      SELECT cu.name FROM web_submissions w JOIN customers cu ON cu.id = w.customer_id WHERE w.id = ${r.body.ref}`;
    expect(c.name).toBe('Sam Solo');
  });

  it('refuses more than is free with the available quantity', async () => {
    const { token } = await link();
    const [a] = await catalog(token);
    const r = await pub<{ unavailable: { key: string; available: number }[] }>(
      'POST', `/api/public/catalog/${token}/offer`, { ...buyer, lines: [{ key: a.key, qty: a.qty + 1 }] });
    expect(r.status).toBe(409);
    expect(r.body.unavailable).toEqual([{ key: a.key, available: a.qty }]);
    const gone = await pub<{ unavailable: unknown[] }>(
      'POST', `/api/public/catalog/${token}/offer`, { ...buyer, lines: [{ key: 'nosuchproduct', qty: 1 }] });
    expect(gone.status).toBe(409);
  });

  it('wants a name, a real email and at least one item', async () => {
    const { token } = await link();
    const [a] = await catalog(token);
    const post = (body: unknown) => pub<{ error: string }>('POST', `/api/public/catalog/${token}/offer`, body);
    expect((await post({ ...buyer, name: '', lines: [{ key: a.key, qty: 1 }] })).status).toBe(400);
    expect((await post({ ...buyer, email: 'nope', lines: [{ key: a.key, qty: 1 }] })).status).toBe(400);
    expect((await post({ ...buyer, lines: [] })).status).toBe(400);
    expect((await post({ ...buyer, lines: [{ key: a.key, qty: 0 }] })).status).toBe(400);
    expect((await post({ ...buyer, lines: [{ key: a.key, qty: 1, target_price: -1 }] })).status).toBe(400);
  });

  it('keeps a trapped offer as spam with no alert', async () => {
    const sql = getTestDb();
    const { token } = await link();
    const [a] = await catalog(token);
    const r = await pub<{ ref: string }>('POST', `/api/public/catalog/${token}/offer`, {
      ...buyer, rs_hp: 'http://spam.example', lines: [{ key: a.key, qty: 1 }],
    });
    expect(r.status).toBe(201);
    const [row] = await sql<{ status: string }[]>`SELECT status FROM web_submissions WHERE id = ${r.body.ref}`;
    expect(row.status).toBe('spam');
    const alerts = await sql`SELECT 1 FROM fb_chat_events WHERE detail->>'submission_id' = ${r.body.ref}`;
    expect(alerts).toHaveLength(0);
    expect(await sql`SELECT 1 FROM customers WHERE lower(contact_email) = 'pat@rack.example'`).toHaveLength(0);
  });

  it('refuses an offer on a switched-off link', async () => {
    const mgr = (await loginAs(ALEX)).token;
    const { token } = await link();
    const [a] = await catalog(token);
    await api('PATCH', '/api/catalog-link', { token: mgr, body: { enabled: false } });
    const r = await pub('POST', `/api/public/catalog/${token}/offer`, { ...buyer, lines: [{ key: a.key, qty: 1 }] });
    expect(r.status).toBe(404);
  });

  it('limits one address to five offers a minute', async () => {
    const { token } = await link();
    const [a] = await catalog(token);
    const from = { 'X-Forwarded-For': '192.0.2.77' };
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      statuses.push((await pub('POST', `/api/public/catalog/${token}/offer`, { ...buyer, lines: [{ key: a.key, qty: 1 }] }, from)).status);
    }
    expect(statuses.slice(0, 5).every((s) => s === 201)).toBe(true);
    expect(statuses[5]).toBe(429);
  });

  it('lets the website read the catalog without credentials', async () => {
    const { token } = await link();
    const r = await pub('GET', `/api/public/catalog/${token}`, undefined, { Origin: 'https://recycleservers.com' });
    expect(r.headers.get('access-control-allow-origin')).toBe('https://recycleservers.com');
    expect(r.headers.get('access-control-allow-credentials')).toBeNull();
  });
});
