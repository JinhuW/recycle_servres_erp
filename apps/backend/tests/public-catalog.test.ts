import { describe, it, expect, beforeEach, vi } from 'vitest';
import sharp from 'sharp';
import app from '../src/index';
import { resetDb, getTestDb } from './helpers/db';
import { api, testEnv } from './helpers/app';
import { loginAs, ALEX, MARCUS } from './helpers/auth';
import { createSellOrderOn } from './helpers/fixtures';
import { freeSellableLine } from './helpers/inventory';

// R2 is not reachable from tests; the photo route reads through this map.
// `r2` also counts reads in flight, and a test can hold them open.
const { stored, r2 } = vi.hoisted(() => ({
  stored: new Map<string, Buffer>(),
  r2: { live: 0, peak: 0, hold: null as Promise<void> | null },
}));
vi.mock('../src/r2', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/r2')>();
  return {
    ...actual,
    getAttachmentBytes: async (_env: unknown, key: string) => {
      r2.live++; r2.peak = Math.max(r2.peak, r2.live);
      try {
        if (r2.hold) await r2.hold;
        return stored.get(key) ?? null;
      } finally { r2.live--; }
    },
  };
});

// A phone shot as stored: EXIF naming the camera, with a GPS block.
const exifJpeg = () => sharp({ create: { width: 1200, height: 900, channels: 3, background: { r: 9, g: 90, b: 60 } } })
  .jpeg().withExif({ IFD0: { Make: 'PhoneCo', Model: 'Pocket 9' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '39/1 44/1 0/1' } })
  .toBuffer();
const plainJpeg = () => sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 1, g: 2, b: 3 } } }).jpeg().toBuffer();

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

// Raw fetch: api() reads the body as text, which mangles image bytes.
const photo = (path: string) =>
  app.fetch(new Request('http://test' + path, { headers: { 'X-Forwarded-For': ip() } }), testEnv);

const tagOf = (url: string) => new URL(url).pathname.split('/').pop()!;

// A free line with a stored label scan and two goods photos (plus a stub that
// must never show), in the order the catalog lists them.
async function lineWithPhotos(mgr: string) {
  const sql = getTestDb();
  const line = await freeSellableLine(mgr, 1);
  const [ls] = await sql<{ id: string; cf_image_id: string }[]>`
    INSERT INTO label_scans (user_id, cf_image_id, delivery_url, category)
    SELECT id, 'label-scans/one-label.jpg', 'https://static.example/label-scans/one-label.jpg', 'RAM'
      FROM users WHERE email = ${ALEX} RETURNING id, cf_image_id`;
  await sql`UPDATE order_lines SET scan_image_id = ${ls.cf_image_id} WHERE id = ${line.id}`;
  const ids: Record<number, string> = {};
  for (const [pos, url, key] of [
    [1, 'https://static.example/p/b.jpg', 'orders/PO-X/lines/b-secret.jpg'],
    [0, 'https://static.example/p/a.jpg', 'orders/PO-X/lines/a-secret.jpg'],
    [2, 'stub-c', 'stub-c'],
  ] as const) {
    const [r] = await sql<{ id: string }[]>`
      INSERT INTO order_line_photos (order_line_id, order_id, filename, size_bytes, mime_type, storage_key, delivery_url, position)
      SELECT id, order_id, 'secret-name.jpg', 1, 'image/jpeg', ${key}, ${url}, ${pos} FROM order_lines WHERE id = ${line.id}
      RETURNING id`;
    ids[pos] = r.id;
  }
  const [{ order_id }] = await sql<{ order_id: string }[]>`SELECT order_id FROM order_lines WHERE id = ${line.id}`;
  return { line, orderId: order_id, scan: ls.id, a: ids[0], b: ids[1], stub: ids[2] };
}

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
      'rank', 'speed', 'interface', 'form_factor', 'description', 'part_number', 'part_numbers', 'conditions', 'qty',
      'image', 'images']);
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

  it('lists the label scan, then the goods photos, by catalog URL only', async () => {
    const mgr = (await loginAs(ALEX)).token;
    const { token } = await link();
    const f = await lineWithPhotos(mgr);
    const raw = await pub('GET', `/api/public/catalog/${token}`);
    const json = JSON.stringify(raw.body);
    for (const leak of ['static.example', f.orderId, 'secret', 'one-label', 'orders/']) expect(json).not.toContain(leak);

    const p = (await catalog(token)).find((x) => (x.images as string[]).some((u) => tagOf(u) === `s${f.scan}`))!;
    expect(p).toBeDefined();
    const images = p.images as string[];
    for (const u of images) expect(new URL(u).pathname).toMatch(new RegExp(`^/api/public/catalog/${token}/photos/[sp][0-9a-f-]{36}$`));
    const mine = images.map(tagOf).filter((t) => [f.scan, f.a, f.b, f.stub].includes(t.slice(1)));
    expect(mine).toEqual([`s${f.scan}`, `p${f.a}`, `p${f.b}`]);
    expect(images.length).toBeLessThanOrEqual(6);
    expect(p.image).toBe(images[0]);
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

describe('GET /api/public/catalog/:token/photos/:tag', () => {
  beforeEach(async () => { await resetDb(); stored.clear(); });

  it('re-encodes every photo at an allowed width and never sends the stored bytes or their EXIF', async () => {
    const mgr = (await loginAs(ALEX)).token;
    const { token } = await link();
    const f = await lineWithPhotos(mgr);
    const jpeg = await exifJpeg();
    // The fixture really carries what must not leave: the camera and a GPS IFD pointer.
    const exif = (await sharp(jpeg).metadata()).exif!;
    expect(exif.toString('latin1')).toContain('PhoneCo');
    expect(exif.indexOf(Buffer.from([0x25, 0x88]))).toBeGreaterThan(-1);
    stored.set('orders/PO-X/lines/a-secret.jpg', jpeg);
    stored.set('label-scans/one-label.jpg', jpeg);

    for (const [tag, q, width] of [
      [`p${f.a}`, '', 1200], [`p${f.a}`, '?w=1600', 1200], [`p${f.a}`, '?w=3200', 1200],
      [`p${f.a}`, '?w=5000', 1200], [`s${f.scan}`, '', 1200], [`p${f.a}`, '?w=320', 320], [`p${f.a}`, '?w=800', 800],
    ] as const) {
      const r = await photo(`/api/public/catalog/${token}/photos/${tag}${q}`);
      expect(r.status, `${tag}${q}`).toBe(200);
      expect(r.headers.get('content-type')).toBe('image/webp');
      expect(r.headers.get('x-content-type-options')).toBe('nosniff');
      expect(r.headers.get('cache-control')).toBe('public, max-age=86400');
      const body = Buffer.from(await r.arrayBuffer());
      expect(body.equals(jpeg)).toBe(false);
      expect(body.toString('latin1')).not.toContain('PhoneCo');
      const meta = await sharp(body).metadata();
      expect(meta.format).toBe('webp');
      expect(meta.width).toBe(width);
      expect(meta.exif).toBeUndefined();
      expect(meta.xmp).toBeUndefined();
    }
  });

  it('answers a lasting 404, not the original, when the photo will not decode', async () => {
    const mgr = (await loginAs(ALEX)).token;
    const { token } = await link();
    const f = await lineWithPhotos(mgr);
    const junk = Buffer.from('not really a jpeg, but stored as one');
    stored.set('orders/PO-X/lines/a-secret.jpg', junk);
    const r = await photo(`/api/public/catalog/${token}/photos/p${f.a}`);
    expect(r.status).toBe(404);
    expect(r.headers.get('retry-after')).toBeNull();
    expect(r.headers.get('cache-control')).toBe('public, max-age=3600');
    expect(Buffer.from(await r.arrayBuffer()).includes(junk)).toBe(false);
  });

  it('answers a lasting 404 for an original past the pixel cap', async () => {
    const mgr = (await loginAs(ALEX)).token;
    const { token } = await link();
    const f = await lineWithPhotos(mgr);
    // 8000 × 5001 is just past 40 MP; a flat PNG keeps it small to store.
    const huge = await sharp({ create: { width: 8000, height: 5001, channels: 3, background: { r: 0, g: 0, b: 0 } } }).png().toBuffer();
    stored.set('orders/PO-X/lines/a-secret.jpg', huge);
    const r = await photo(`/api/public/catalog/${token}/photos/p${f.a}?w=320`);
    expect(r.status).toBe(404);
    expect(r.headers.get('cache-control')).toBe('public, max-age=3600');
  });

  it('serves a photo taller than WebP allows, scaled to fit', async () => {
    const mgr = (await loginAs(ALEX)).token;
    const { token } = await link();
    const f = await lineWithPhotos(mgr);
    const tall = await sharp({ create: { width: 400, height: 20000, channels: 3, background: { r: 5, g: 5, b: 5 } } }).png().toBuffer();
    stored.set('orders/PO-X/lines/a-secret.jpg', tall);
    const r = await photo(`/api/public/catalog/${token}/photos/p${f.a}?w=1600`);
    expect(r.status).toBe(200);
    const meta = await sharp(Buffer.from(await r.arrayBuffer())).metadata();
    expect(meta.height).toBeLessThanOrEqual(16383);
  });

  it('reads at most two originals at once, queues a page of thumbnails, and turns a flood away with 503', async () => {
    const mgr = (await loginAs(ALEX)).token;
    const { token } = await link();
    const f = await lineWithPhotos(mgr);
    stored.set('orders/PO-X/lines/a-secret.jpg', await plainJpeg());
    let release!: () => void;
    r2.hold = new Promise((r) => { release = r; });
    r2.peak = 0;
    try {
      let settled = 0;
      // Two reading and 96 waiting; the five past the queue are refused while
      // the first two are still reading.
      const all = Array.from({ length: 103 }, () =>
        photo(`/api/public/catalog/${token}/photos/p${f.a}?w=320`).finally(() => { settled++; }));
      await vi.waitFor(() => expect(settled).toBe(5), { timeout: 5_000 });
      expect(r2.live).toBe(2);
      release();
      const statuses = (await Promise.all(all)).map((r) => r.status);
      expect(r2.peak).toBe(2);
      expect(statuses.filter((s) => s === 200)).toHaveLength(98);
      expect(statuses.filter((s) => s === 503)).toHaveLength(5);
    } finally {
      r2.hold = null;
      release();
    }
  });

  it('lists and serves image/jpg photos and .jfif scans, and lists no photo of a type it will not serve', async () => {
    const mgr = (await loginAs(ALEX)).token;
    const sql = getTestDb();
    const { token } = await link();
    const f = await lineWithPhotos(mgr);
    const jpeg = await plainJpeg();
    await sql`UPDATE order_line_photos SET mime_type = 'image/jpg' WHERE id = ${f.a}`;
    await sql`UPDATE order_line_photos SET mime_type = 'application/pdf' WHERE id = ${f.b}`;
    await sql`UPDATE label_scans SET cf_image_id = 'label-scans/one-scan.JFIF' WHERE id = ${f.scan}`;
    await sql`UPDATE order_lines SET scan_image_id = 'label-scans/one-scan.JFIF' WHERE id = ${f.line.id}`;
    stored.set('orders/PO-X/lines/a-secret.jpg', jpeg);
    stored.set('orders/PO-X/lines/b-secret.jpg', jpeg);
    stored.set('label-scans/one-scan.JFIF', jpeg);

    const p = (await catalog(token)).find((x) => (x.images as string[]).some((u) => tagOf(u) === `p${f.a}`))!;
    expect((p.images as string[]).map(tagOf)).toEqual([`s${f.scan}`, `p${f.a}`]);
    expect((await photo(`/api/public/catalog/${token}/photos/p${f.a}`)).status).toBe(200);
    expect((await photo(`/api/public/catalog/${token}/photos/s${f.scan}`)).status).toBe(200);
    expect((await photo(`/api/public/catalog/${token}/photos/p${f.b}`)).status).toBe(404);

    // A scan with no image extension (an image dragged off a web page) is left out too.
    await sql`UPDATE label_scans SET cf_image_id = 'label-scans/one-download' WHERE id = ${f.scan}`;
    await sql`UPDATE order_lines SET scan_image_id = 'label-scans/one-download' WHERE id = ${f.line.id}`;
    const again = (await catalog(token)).find((x) => (x.images as string[]).some((u) => tagOf(u) === `p${f.a}`))!;
    expect((again.images as string[]).map(tagOf)).toEqual([`p${f.a}`]);
    expect((await photo(`/api/public/catalog/${token}/photos/s${f.scan}`)).status).toBe(404);
  });

  it('answers 404 for a bad token, an unknown or stub tag, a missing object, or a line no longer listed', async () => {
    const mgr = (await loginAs(ALEX)).token;
    const sql = getTestDb();
    const { token } = await link();
    const f = await lineWithPhotos(mgr);
    stored.set('orders/PO-X/lines/a-secret.jpg', await plainJpeg());
    const at = (tag: string, tok = token) => photo(`/api/public/catalog/${tok}/photos/${tag}`);

    expect((await at(`p${f.a}`)).status).toBe(200);
    expect((await at(`p${f.a}`, 'not-a-token')).status).toBe(404);
    expect((await at(`p${crypto.randomUUID()}`)).status).toBe(404);
    expect((await at(`x${f.a}`)).status).toBe(404);
    expect((await at('p../../etc')).status).toBe(404);
    expect((await at(`p${f.stub}`)).status).toBe(404);
    // Listed, but its object is gone from storage.
    expect((await at(`p${f.b}`)).status).toBe(404);

    await sql`UPDATE order_lines SET status = 'In Transit' WHERE id = ${f.line.id}`;
    expect((await at(`p${f.a}`)).status).toBe(404);
  });

  it('answers 404 once a committed sell order holds the whole line', async () => {
    const mgr = (await loginAs(ALEX)).token;
    const { token } = await link();
    const f = await lineWithPhotos(mgr);
    stored.set('orders/PO-X/lines/a-secret.jpg', await plainJpeg());
    const so = await createSellOrderOn(mgr, f.line.id, 'X', f.line.qty);
    expect((await photo(`/api/public/catalog/${token}/photos/p${f.a}`)).status).toBe(200);
    await api('POST', `/api/sell-orders/${so}/status`, { token: mgr, body: { to: 'Awaiting payment', note: 'a' } });
    expect((await photo(`/api/public/catalog/${token}/photos/p${f.a}`)).status).toBe(404);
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

  it('files and links no customer; one on file under the email is only an unverified hint', async () => {
    const sql = getTestDb();
    const { token } = await link();
    const [a] = await catalog(token);
    const send = (extra: Record<string, unknown> = {}) => pub<{ ref: string }>(
      'POST', `/api/public/catalog/${token}/offer`, { ...buyer, ...extra, lines: [{ key: a.key, qty: 1 }] });

    const first = await send();
    expect(first.status).toBe(201);
    expect(await sql`SELECT 1 FROM customers WHERE lower(contact_email) = 'pat@rack.example'`).toHaveLength(0);
    const [w1] = await sql<{ customer_id: string | null }[]>`SELECT customer_id FROM web_submissions WHERE id = ${first.body.ref}`;
    expect(w1.customer_id).toBeNull();
    const [ev1] = await sql<{ alert: string }[]>`SELECT alert FROM fb_chat_events WHERE detail->>'submission_id' = ${first.body.ref}`;
    expect(ev1.alert).not.toContain('Customer:');

    const [known] = await sql<{ id: string }[]>`
      INSERT INTO customers (name, contact_email) VALUES ('Rack Company LLC', 'pat@rack.example') RETURNING id`;
    // Anyone can type a known buyer's address: the offer stays unlinked, and
    // the alert and the lead only say the email matches.
    const second = await send({ email: 'PAT@rack.EXAMPLE' });
    expect(second.status).toBe(201);
    const [w2] = await sql<{ customer_id: string | null }[]>`SELECT customer_id FROM web_submissions WHERE id = ${second.body.ref}`;
    expect(w2.customer_id).toBeNull();
    const [ev2] = await sql<{ alert: string }[]>`SELECT alert FROM fb_chat_events WHERE detail->>'submission_id' = ${second.body.ref}`;
    expect(ev2.alert).toContain('Email matches customer Rack Company LLC (not verified)');
    expect(ev2.alert).not.toContain('Customer:');
    expect(ev2.alert).not.toContain('existing');
    expect(await sql`SELECT 1 FROM customers WHERE lower(contact_email) = 'pat@rack.example'`).toHaveLength(1);

    type Sub = { customer: { id: string } | null; customerMatch: { id: string; name: string } | null };
    const mgr = (await loginAs(ALEX)).token;
    const lead = await api<{ submission: Sub }>('GET', `/api/web-submissions/${second.body.ref}`, { token: mgr });
    expect(lead.body.submission.customer).toBeNull();
    expect(lead.body.submission.customerMatch).toEqual({ id: known.id, name: 'Rack Company LLC' });
    // A manager's Save as customer is what links it.
    const linked = await api<{ submission: Sub }>('POST', `/api/web-submissions/${second.body.ref}/customer`, { token: mgr });
    expect(linked.status).toBe(201);
    expect(linked.body.submission.customer).toMatchObject({ id: known.id });
    expect(linked.body.submission.customerMatch).toBeNull();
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

describe('POST /api/web-submissions/:id/customer', () => {
  beforeEach(async () => { await resetDb(); });

  const offer = async (token: string, key: string, extra: Record<string, unknown> = {}) => {
    const r = await pub<{ ref: string }>('POST', `/api/public/catalog/${token}/offer`, { ...buyer, ...extra, lines: [{ key, qty: 1 }] });
    expect(r.status).toBe(201);
    return r.body.ref;
  };
  type Filed = { customer: { id: string; name: string; created: boolean }; submission: { customer: { id: string; name: string } | null } };

  it('files the buyer as a Customer, and links a returning email to the same one', async () => {
    const sql = getTestDb();
    const mgr = (await loginAs(ALEX)).token;
    const { token } = await link();
    const [a] = await catalog(token);
    const ref = await offer(token, a.key);

    const r = await api<Filed>('POST', `/api/web-submissions/${ref}/customer`, { token: mgr });
    expect(r.status).toBe(201);
    expect(r.body.customer.created).toBe(true);
    expect(r.body.submission.customer).toEqual({ id: r.body.customer.id, name: 'Rack Co' });
    const [c] = await sql<{ name: string; contact_name: string; contact_email: string; contact_phone: string; tags: string[]; notes: string }[]>`
      SELECT name, contact_name, contact_email, contact_phone, tags, notes FROM customers WHERE id = ${r.body.customer.id}`;
    expect(c).toMatchObject({ name: 'Rack Co', contact_name: 'Pat Buyer', contact_email: 'pat@rack.example', contact_phone: '303-555-0199', tags: ['New'] });
    expect(c.notes).toContain(ref);
    expect((await api('POST', `/api/web-submissions/${ref}/customer`, { token: mgr })).status).toBe(409);

    // A second offer under the same email waits for a manager too, and links
    // to the same customer, which staff renamed.
    await sql`UPDATE customers SET name = 'Rack Company LLC', notes = 'net 30' WHERE id = ${r.body.customer.id}`;
    const later = await offer(token, a.key, { email: 'PAT@rack.EXAMPLE', company: undefined });
    const [w] = await sql<{ customer_id: string | null }[]>`SELECT customer_id FROM web_submissions WHERE id = ${later}`;
    expect(w.customer_id).toBeNull();
    const again = await api<Filed>('POST', `/api/web-submissions/${later}/customer`, { token: mgr });
    expect(again.status).toBe(201);
    expect(again.body.customer).toEqual({ id: r.body.customer.id, name: 'Rack Company LLC', created: false });
    expect(await sql`SELECT 1 FROM customers WHERE lower(contact_email) = 'pat@rack.example'`).toHaveLength(1);
    const [kept] = await sql<{ notes: string }[]>`SELECT notes FROM customers WHERE id = ${r.body.customer.id}`;
    expect(kept.notes).toBe('net 30');
  });

  it('names a buyer with no company by their own name', async () => {
    const mgr = (await loginAs(ALEX)).token;
    const { token } = await link();
    const [a] = await catalog(token);
    const ref = await offer(token, a.key, { name: 'Sam Solo', email: 'sam@solo.example', company: undefined });
    const r = await api<Filed>('POST', `/api/web-submissions/${ref}/customer`, { token: mgr });
    expect(r.body.customer.name).toBe('Sam Solo');
  });

  it('is manager-only and only for a catalog offer', async () => {
    const sql = getTestDb();
    const mgr = (await loginAs(ALEX)).token;
    const purchaser = (await loginAs(MARCUS)).token;
    const { token } = await link();
    const [a] = await catalog(token);
    const ref = await offer(token, a.key);
    expect((await api('POST', `/api/web-submissions/${ref}/customer`, { token: purchaser })).status).toBe(403);
    expect(await sql`SELECT 1 FROM customers WHERE lower(contact_email) = 'pat@rack.example'`).toHaveLength(0);

    await sql`
      INSERT INTO web_submissions (id, site, kind, email, payload)
      VALUES ('WS-QUOTE-1', 'recycleservers', 'quote', 'q@example.com', '{}'::jsonb)`;
    expect((await api('POST', '/api/web-submissions/WS-QUOTE-1/customer', { token: mgr })).status).toBe(400);
    expect((await api('POST', '/api/web-submissions/WS-NOPE/customer', { token: mgr })).status).toBe(404);
  });
});
