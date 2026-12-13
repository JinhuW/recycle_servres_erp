import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDb, getTestDb } from './helpers/db';
import { api, testEnv } from './helpers/app';
import { loginAs, ALEX, SOFIA, MARCUS, EBAY } from './helpers/auth';
import { freeSellableLine } from './helpers/inventory';
import { ebayTokenCache, requireEbay } from '../src/ebay/connection';
import { prepareOfferTx, PublishRefusal, publishPreparedTx } from '../src/ebay/publish';
import { EBAY_SYNC_LOCK, noteSyncFailure, syncEbayOrders } from '../src/ebay/sync';
import { ebayKey, seal, unseal } from '../src/lib/sealed';
import type { Env } from '../src/types';

// The ERP side of the eBay API: Settings ▸ eBay's OAuth round trip, publish,
// the price/end hooks and the order sync. eBay is never reached: global fetch
// is stubbed with a script that answers by method and path, and records every
// call so the tests can read what the ERP sent.

const EBAY_ENV = {
  EBAY_CLIENT_ID: 'RecycleS-erp-SBX-abc',
  EBAY_CLIENT_SECRET: 'SBX-secret', // pragma: allowlist secret
  EBAY_RU_NAME: 'Recycle_Servers-RecycleS-erp-SB-xyz',
  EBAY_ENV: 'sandbox',
};
const env = { ...testEnv, ...EBAY_ENV } as Env;

const REFRESH = 'v^1.1#i^1#REFRESH-SECRET-abc';
const ACCESS = 'v^1.1#i^1#ACCESS-SECRET-xyz';

type Call = { method: string; host: string; path: string; query: URLSearchParams; body: unknown };
type Handler = (call: Call) => Response | undefined;

const json = (body: unknown, status = 200) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json' },
  });
const noContent = () => new Response(null, { status: 204 });
const ebayError = (status: number, errorId: number, message: string) =>
  json({ errors: [{ errorId, domain: 'API_INVENTORY', category: 'REQUEST', message, longMessage: message }] }, status);

let calls: Call[] = [];
let handlers: Handler[] = [];

// Answers the token endpoint by default; each test adds handlers in front.
function onEbay(h: Handler) { handlers.unshift(h); }
const called = (method: string, path: string | RegExp) =>
  calls.filter(c => c.method === method && (typeof path === 'string' ? c.path === path : path.test(c.path)));

beforeEach(() => {
  calls = [];
  handlers = [(c) => (c.path === '/identity/v1/oauth2/token'
    ? json({ access_token: ACCESS, expires_in: 7200, token_type: 'User Access Token' })
    : undefined)];
  ebayTokenCache.clear();
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const raw = init?.body === undefined || init.body === null ? undefined : String(init.body);
    let body: unknown = raw;
    try { body = raw === undefined ? undefined : JSON.parse(raw); } catch { /* form body */ }
    const call = { method: init?.method ?? 'GET', host: url.host, path: url.pathname, query: url.searchParams, body };
    calls.push(call);
    for (const h of handlers) {
      const r = h(call);
      if (r) return r;
    }
    throw new Error(`unexpected eBay call ${call.method} ${url}`);
  }));
});
afterEach(() => { vi.unstubAllGlobals(); });

async function connect(over: Record<string, unknown> = {}) {
  const db = getTestDb();
  const row = {
    id: 1, environment: 'sandbox', refresh_token_sealed: seal(REFRESH, ebayKey(env)!),
    refresh_token_expires_at: new Date(Date.now() + 500 * 86_400_000), ebay_username: 'rs-seller',
    merchant_location_key: 'denver', fulfillment_policy_id: 'fp-1', payment_policy_id: 'pp-1',
    return_policy_id: 'rp-1', ...over,
  };
  await db`INSERT INTO ebay_connection ${db(row)}`;
}

// Lots already used by this test, so a second listing comes from another lot.
const usedLines = new Set<string>();
beforeEach(() => { usedLines.clear(); });

/** A Queued listing on a RAM lot (of at least `lotMin` units) with one uploaded photo. */
async function queuedListing(
  token: string, qty = 2, price = 45, lotMin = qty,
): Promise<{ id: string; lineId: string; lotQty: number }> {
  const db = getTestDb();
  const line = await freeSellableLine(token, lotMin, usedLines);
  usedLines.add(line.id);
  await db`
    UPDATE order_lines SET category = 'RAM', brand = 'Samsung', capacity = '32GB', generation = 'DDR4',
           speed = '2666', classification = 'RDIMM', part_number = 'M393A4K40CB2-CTD', condition = 'Used'
    WHERE id = ${line.id}
  `;
  const [{ order_id }] = await db<{ order_id: string }[]>`SELECT order_id FROM order_lines WHERE id = ${line.id}`;
  await db`
    INSERT INTO order_line_photos (order_line_id, order_id, filename, size_bytes, mime_type, storage_key, delivery_url)
    VALUES (${line.id}, ${order_id}, 'a.jpg', 1000, 'image/jpeg', 'k/a.jpg', 'https://static.example.com/k/a.jpg')
  `;
  const r = await api<{ ids: string[] }>('POST', '/api/ebay/listings', {
    token, body: { inventoryId: line.id, listings: [{ qty, listPrice: price, title: 'Samsung 32GB DDR4 RDIMM' }] },
  });
  expect(r.status).toBe(201);
  return { id: r.body.ids[0], lineId: line.id, lotQty: line.qty };
}

/** A listing already published as offer off-9 (item 110555000999); `n` varies both for a second one. */
async function listedListing(token: string, qty = 3, n = 9, lotMin = qty) {
  const l = await queuedListing(token, qty, 45, lotMin);
  const itemId = `11055500099${n}`;
  await getTestDb()`
    UPDATE ebay_listings SET status = 'Listed', listed_at = NOW(), ebay_offer_id = ${`off-${n}`},
           ebay_item_id = ${itemId}, ebay_url = ${`https://sandbox.ebay.com/itm/${itemId}`}
    WHERE id = ${l.id}
  `;
  return l;
}

const listing = async (id: string) => (await getTestDb()<{
  status: string; ebay_offer_id: string | null; ebay_item_id: string | null; ebay_url: string | null;
  list_price: string; qty: number; ebay_recheck: boolean; sold_out_at: Date | null; end_reason: string | null;
}[]>`
  SELECT status, ebay_offer_id, ebay_item_id, ebay_url, list_price, qty, ebay_recheck, sold_out_at, end_reason
  FROM ebay_listings WHERE id = ${id}`)[0];

// What the sell-order picker offers of a lot: absent means nothing.
async function pickerQty(token: string, lineId: string): Promise<number> {
  const r = await api<{ items: { inventoryId: string; availableQty: number }[] }>(
    'GET', '/api/sell-orders/sellable?q=M393A4K40CB2-CTD', { token });
  expect(r.status).toBe(200);
  return r.body.items.find(i => i.inventoryId === lineId)?.availableQty ?? 0;
}

type SaleOutcome = {
  sellOrderId: string; saleId: string; listingStatus: string; remaining: number; error?: string;
  possibleDuplicateOf?: { saleId: string; sellOrderId: string | null };
};
const markSold = (token: string, id: string, qty: number, ebayOrderId: string) =>
  api<SaleOutcome>('POST', `/api/ebay/listings/${id}/sales`, { token, body: { qty, unitPrice: 40, ebayOrderId } });
const confirmSale = (token: string, saleId: string, body: Record<string, unknown> = {}) =>
  api<SaleOutcome>('POST', `/api/ebay/sales/${saleId}/confirm`, { token, body });
const closeSellOrder = (token: string, soId: string) => api('POST', `/api/sell-orders/${soId}/status`, {
  token, body: { to: 'Closed', closeReasonId: 'customer_cancelled', note: 'buyer cancelled on eBay' },
});
const events = (id: string, kind: string) => getTestDb()<{ detail: Record<string, unknown>; actor_id: string | null }[]>`
  SELECT detail, actor_id FROM ebay_listing_events WHERE listing_id = ${id} AND kind = ${kind} ORDER BY created_at, id`;

describe('eBay connection: OAuth', () => {
  beforeEach(async () => { await resetDb(); });

  async function start(token: string) {
    const r = await api('GET', '/api/ebay/oauth/start', { token, env: EBAY_ENV });
    expect(r.status).toBe(302);
    const to = new URL(r.headers.get('location')!);
    expect(to.origin).toBe('https://auth.sandbox.ebay.com');
    expect(to.searchParams.get('redirect_uri')).toBe(EBAY_ENV.EBAY_RU_NAME);
    expect(to.searchParams.get('scope')).toContain('sell.inventory');
    return to.searchParams.get('state')!;
  }
  const callback = (token: string | undefined, q: Record<string, string>) =>
    api('GET', `/api/ebay/oauth/callback?${new URLSearchParams(q)}`, { token, env: EBAY_ENV });
  const outcome = (r: { headers: Headers }) => r.headers.get('location');

  function accountAnswers() {
    onEbay((c) => {
      if (c.path === '/identity/v1/oauth2/token') {
        return json({
          access_token: ACCESS, expires_in: 7200, refresh_token: REFRESH,
          refresh_token_expires_in: 47_304_000, token_type: 'User Access Token',
        });
      }
      if (c.host === 'apiz.sandbox.ebay.com' && c.path === '/commerce/identity/v1/user/') {
        return json({ userId: 'u-77', username: 'rs-seller' });
      }
      if (c.path === '/sell/inventory/v1/location') {
        return json({ locations: [
          { merchantLocationKey: 'old', merchantLocationStatus: 'DISABLED' },
          { merchantLocationKey: 'denver', merchantLocationStatus: 'ENABLED' },
        ] });
      }
      if (c.path === '/sell/account/v1/fulfillment_policy') {
        return json({ fulfillmentPolicies: [
          { fulfillmentPolicyId: 'fp-a', name: 'A', categoryTypes: [{ name: 'ALL_EXCLUDING_MOTORS_VEHICLES' }] },
          { fulfillmentPolicyId: 'fp-b', name: 'B', categoryTypes: [{ name: 'ALL_EXCLUDING_MOTORS_VEHICLES', default: true }] },
        ] });
      }
      if (c.path === '/sell/account/v1/payment_policy') {
        return json({ paymentPolicies: [{ paymentPolicyId: 'pp-only', name: 'Only' }] });
      }
      if (c.path === '/sell/account/v1/return_policy') {
        return json({ returnPolicies: [
          { returnPolicyId: 'rp-a', name: '30 days' }, { returnPolicyId: 'rp-b', name: 'None' },
        ] });
      }
      return undefined;
    });
  }

  it('connects: state checked, token sealed, defaults picked, and no response carries a token', async () => {
    const { token } = await loginAs(ALEX);
    accountAnswers();
    const state = await start(token);
    const r = await callback(token, { code: 'v^1.1#code', state });
    expect(outcome(r)).toBe('/#/settings?section=ebay&ebay=connected');

    const exchange = called('POST', '/identity/v1/oauth2/token')[0];
    expect(String(exchange.body)).toContain('grant_type=authorization_code');
    expect(String(exchange.body)).toContain(`redirect_uri=${EBAY_ENV.EBAY_RU_NAME}`);

    const [row] = await getTestDb()<{ refresh_token_sealed: string; fulfillment_policy_id: string; payment_policy_id: string;
      return_policy_id: string | null; merchant_location_key: string; ebay_username: string; setup_issues: unknown }[]>`
      SELECT * FROM ebay_connection`;
    expect(row.refresh_token_sealed).not.toContain('REFRESH-SECRET');
    expect(unseal(row.refresh_token_sealed, ebayKey(env)!)).toBe(REFRESH);
    expect(row).toMatchObject({
      merchant_location_key: 'denver', fulfillment_policy_id: 'fp-b', payment_policy_id: 'pp-only',
      return_policy_id: null, ebay_username: 'rs-seller',
    });
    expect(row.setup_issues).toEqual([{ field: 'returnPolicyId', reason: 'ambiguous' }]);

    const status = await api<Record<string, unknown>>('GET', '/api/ebay/connection', { token, env: EBAY_ENV });
    expect(status.status).toBe(200);
    expect(status.body).toMatchObject({
      configured: true, connected: true, environment: 'sandbox', account: { userId: 'u-77', username: 'rs-seller' },
      missingDefaults: ['returnPolicyId'], reconnectSoon: false,
    });
    const text = JSON.stringify(status.body);
    for (const secret of [REFRESH, ACCESS, 'REFRESH-SECRET', 'ACCESS-SECRET', row.refresh_token_sealed]) {
      expect(text).not.toContain(secret);
    }
    expect(text).not.toContain('refresh_token_sealed');
  });

  it('refuses a callback whose state is unknown, reused, expired, another user’s, or without a session', async () => {
    const { token } = await loginAs(ALEX);
    const { token: sofia } = await loginAs(SOFIA);
    accountAnswers();

    expect(outcome(await callback(token, { code: 'c', state: 'made-up' }))).toContain('reason=state');

    const s1 = await start(token);
    expect(outcome(await callback(sofia, { code: 'c', state: s1 }))).toContain('reason=state');
    // The other user's attempt spent it.
    expect(outcome(await callback(token, { code: 'c', state: s1 }))).toContain('reason=state');

    const s2 = await start(token);
    await getTestDb()`UPDATE ebay_oauth_states SET expires_at = NOW() - INTERVAL '1 minute'`;
    expect(outcome(await callback(token, { code: 'c', state: s2 }))).toContain('reason=state');

    const s3 = await start(token);
    expect(outcome(await callback(undefined, { code: 'c', state: s3 }))).toContain('reason=session');

    const s4 = await start(token);
    expect(outcome(await callback(token, { state: s4 }))).toContain('reason=declined');

    expect(called('POST', '/identity/v1/oauth2/token')).toHaveLength(0);
    expect((await getTestDb()`SELECT 1 FROM ebay_connection`).length).toBe(0);

    const s5 = await start(token);
    expect(outcome(await callback(token, { code: 'c', state: s5 }))).toContain('ebay=connected');
    expect(outcome(await callback(token, { code: 'c', state: s5 }))).toContain('reason=state');
  });

  it('is manager-only; disconnect forgets the account', async () => {
    const { token: purchaser } = await loginAs(MARCUS);
    const { token: operator } = await loginAs(EBAY);
    for (const t of [purchaser, operator]) {
      expect((await api('GET', '/api/ebay/connection', { token: t, env: EBAY_ENV })).status).toBe(403);
      expect((await api('GET', '/api/ebay/oauth/start', { token: t, env: EBAY_ENV })).status).toBe(403);
      expect((await api('DELETE', '/api/ebay/connection', { token: t, env: EBAY_ENV })).status).toBe(403);
      expect((await api('POST', '/api/ebay/sync', { token: t, env: EBAY_ENV })).status).toBe(403);
    }
    const { token } = await loginAs(ALEX);
    await connect();
    expect((await api('DELETE', '/api/ebay/connection', { token, env: EBAY_ENV })).status).toBe(200);
    const after = await api<{ connected: boolean }>('GET', '/api/ebay/connection', { token, env: EBAY_ENV });
    expect(after.body.connected).toBe(false);
  });

  it('start goes back to Settings when the server has no eBay keys', async () => {
    const { token } = await loginAs(ALEX);
    const r = await api('GET', '/api/ebay/oauth/start', { token });
    expect(r.status).toBe(302);
    expect(r.headers.get('location')).toBe('/#/settings?section=ebay&ebay=error&reason=not_configured');
  });

  it('a reconnect keeps the order history only for an account eBay names as the same one', async () => {
    const { token } = await loginAs(ALEX);
    accountAnswers();
    let identity: () => Response = () => ebayError(500, 1, 'identity is down');
    onEbay((c) => (c.path === '/commerce/identity/v1/user/' ? identity() : undefined));
    const reconnect = async () => {
      expect(outcome(await callback(token, { code: 'c', state: await start(token) }))).toContain('ebay=connected');
    };
    const db = getTestDb();
    const cursor = async () => (await db<{ sync_cursor: Date | null }[]>`SELECT sync_cursor FROM ebay_connection`)[0].sync_cursor;
    const setCursor = () => db`UPDATE ebay_connection SET sync_cursor = NOW() - INTERVAL '1 hour'`;

    // eBay named nobody, twice: that is not "the same account".
    await reconnect();
    await setCursor();
    await reconnect();
    expect(await cursor()).toBeNull();

    // Unknown then named: still not known to be the same.
    await setCursor();
    identity = () => json({ userId: 'u-77', username: 'rs-seller' });
    await reconnect();
    expect(await cursor()).toBeNull();

    await setCursor();
    await reconnect();
    expect(await cursor()).not.toBeNull();

    identity = () => json({ userId: 'u-88', username: 'other-seller' });
    await reconnect();
    expect(await cursor()).toBeNull();
  });

  it('an unreadable stored sign-in asks for a reconnect instead of failing', async () => {
    const { token } = await loginAs(ALEX);
    // Sealed under a key this server doesn't have, as after an EBAY_KEY change.
    await connect({ refresh_token_sealed: seal(REFRESH, Buffer.alloc(32, 7)) });
    const queued = await queuedListing(token);
    const live = await listedListing(token);

    const publish = await api<{ error: string }>('POST', `/api/ebay/listings/${queued.id}/publish`, { token, env: EBAY_ENV });
    expect(publish.status).toBe(409);
    expect(publish.body.error).toContain('reconnect');
    expect((await api('POST', `/api/ebay/listings/${live.id}/end`, { token, env: EBAY_ENV, body: { reason: 'no_buyer' } })).status).toBe(409);
    expect((await api('PATCH', `/api/ebay/listings/${live.id}`, { token, env: EBAY_ENV, body: { listPrice: 30 } })).status).toBe(409);
    expect((await listing(live.id)).status).toBe('Listed');

    const card = await api<Record<string, unknown>>('GET', '/api/ebay/connection', { token, env: EBAY_ENV });
    expect(card.body).toMatchObject({ connected: true, tokenReadable: false });

    expect(await syncEbayOrders(env)).toMatchObject({ skipped: 'reconnect_needed' });
    const [conn] = await getTestDb()<{ last_error: string }[]>`SELECT last_error FROM ebay_connection`;
    expect(conn.last_error).toContain('reconnect');
    const now = await api<{ error: string }>('POST', '/api/ebay/sync', { token, env: EBAY_ENV });
    expect(now.status).toBe(409);
    expect(now.body.error).toBe(conn.last_error);
    expect(calls).toHaveLength(0);
  });

  it('a readable sign-in says so', async () => {
    const { token } = await loginAs(ALEX);
    await connect();
    const card = await api<Record<string, unknown>>('GET', '/api/ebay/connection', { token, env: EBAY_ENV });
    expect(card.body).toMatchObject({ connected: true, tokenReadable: true });
  });
});

describe('eBay publish and the listing hooks', () => {
  beforeEach(async () => { await resetDb(); await connect(); });

  function publishAnswers(opts: { offers?: unknown[]; publish?: () => Response } = {}) {
    onEbay((c) => {
      if (c.method === 'PUT' && c.path.startsWith('/sell/inventory/v1/inventory_item/')) return noContent();
      if (c.method === 'GET' && c.path === '/sell/inventory/v1/offer') {
        return opts.offers ? json({ offers: opts.offers }) : ebayError(404, 25713, 'This Offer is not available.');
      }
      if (c.method === 'POST' && c.path === '/sell/inventory/v1/offer') return json({ offerId: 'off-1' }, 201);
      if (c.method === 'PUT' && /^\/sell\/inventory\/v1\/offer\/[^/]+$/.test(c.path)) return noContent();
      if (c.method === 'POST' && /\/offer\/[^/]+\/publish$/.test(c.path)) {
        return opts.publish ? opts.publish() : json({ listingId: '110555000111' });
      }
      return undefined;
    });
  }

  it('publishes a Queued listing and marks it Listed with the offer and item', async () => {
    const { token } = await loginAs(ALEX);
    const { id } = await queuedListing(token, 2, 45);
    publishAnswers();
    const r = await api<Record<string, unknown>>('POST', `/api/ebay/listings/${id}/publish`, { token, env: EBAY_ENV });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      status: 'Listed', offerId: 'off-1', itemId: '110555000111', url: 'https://sandbox.ebay.com/itm/110555000111',
    });
    expect(await listing(id)).toMatchObject({
      status: 'Listed', ebay_offer_id: 'off-1', ebay_item_id: '110555000111',
    });

    const sku = `RS-${id}`;
    const item = called('PUT', `/sell/inventory/v1/inventory_item/${sku}`)[0].body as Record<string, any>;
    expect(item.condition).toBe('USED_EXCELLENT');
    expect(item.availability.shipToLocationAvailability.quantity).toBe(2);
    expect(item.product).toMatchObject({
      title: 'Samsung 32GB DDR4 RDIMM', imageUrls: ['https://static.example.com/k/a.jpg'], mpn: 'M393A4K40CB2-CTD',
    });
    expect(item.product.aspects.Brand).toEqual(['Samsung']);
    const offer = called('POST', '/sell/inventory/v1/offer')[0].body as Record<string, any>;
    expect(offer).toMatchObject({
      sku, marketplaceId: 'EBAY_US', format: 'FIXED_PRICE', availableQuantity: 2, categoryId: '170083',
      merchantLocationKey: 'denver', pricingSummary: { price: { value: '45.00', currency: 'USD' } },
      listingPolicies: { fulfillmentPolicyId: 'fp-1', paymentPolicyId: 'pp-1', returnPolicyId: 'rp-1' },
    });
    const [ev] = await getTestDb()<{ detail: Record<string, unknown> }[]>`
      SELECT detail FROM ebay_listing_events WHERE listing_id = ${id} AND kind = 'listed'`;
    expect(ev.detail).toMatchObject({ offerId: 'off-1', itemId: '110555000111', via: 'api' });

    const again = await api('POST', `/api/ebay/listings/${id}/publish`, { token, env: EBAY_ENV });
    expect(again.status).toBe(409);
  });

  it('a publish eBay fails halfway leaves the listing Queued, and the retry reuses the offer', async () => {
    const { token } = await loginAs(ALEX);
    const { id } = await queuedListing(token);
    publishAnswers({ publish: () => ebayError(500, 25001, 'A system error has occurred.') });
    const first = await api<{ error: string; ebay: { errorId: number; message: string }[] }>(
      'POST', `/api/ebay/listings/${id}/publish`, { token, env: EBAY_ENV });
    expect(first.status).toBe(502);
    expect(first.body.ebay).toEqual([expect.objectContaining({ errorId: 25001, message: 'A system error has occurred.' })]);
    expect(first.body.error).toContain('A system error has occurred.');
    // The offer's id is on record before the offer is published: it is what
    // says this listing may be live.
    expect(await listing(id)).toMatchObject({ status: 'Queued', ebay_offer_id: 'off-1' });

    calls = [];
    handlers = handlers.slice(-1);
    publishAnswers({ offers: [{ offerId: 'off-1', sku: `RS-${id}`, status: 'UNPUBLISHED' }] });
    const retry = await api('POST', `/api/ebay/listings/${id}/publish`, { token, env: EBAY_ENV });
    expect(retry.status).toBe(200);
    expect(called('POST', '/sell/inventory/v1/offer')).toHaveLength(0);
    expect(called('PUT', '/sell/inventory/v1/offer/off-1')).toHaveLength(1);
    expect(called('POST', '/sell/inventory/v1/offer/off-1/publish')).toHaveLength(1);
    expect(await listing(id)).toMatchObject({ status: 'Listed', ebay_offer_id: 'off-1' });
  });

  it('an offer eBay already published is only recorded', async () => {
    const { token } = await loginAs(ALEX);
    const { id } = await queuedListing(token);
    publishAnswers({
      offers: [{ offerId: 'off-1', status: 'PUBLISHED', listing: { listingId: '110555000222', listingStatus: 'ACTIVE' } }],
    });
    const r = await api('POST', `/api/ebay/listings/${id}/publish`, { token, env: EBAY_ENV });
    expect(r.status).toBe(200);
    expect(called('POST', /\/publish$/)).toHaveLength(0);
    expect(await listing(id)).toMatchObject({ status: 'Listed', ebay_item_id: '110555000222' });
  });

  /** A listing whose publish got an offer made (off-1) and then failed: Queued, with the offer id. */
  async function halfPublished(token: string, qty = 2) {
    const l = await queuedListing(token, qty);
    publishAnswers({ publish: () => ebayError(500, 25001, 'A system error has occurred.') });
    expect((await api('POST', `/api/ebay/listings/${l.id}/publish`, { token, env: EBAY_ENV })).status).toBe(502);
    expect(await listing(l.id)).toMatchObject({ status: 'Queued', ebay_offer_id: 'off-1' });
    calls = [];
    handlers = handlers.slice(-1);
    return l;
  }
  const LIVE = { offerId: 'off-1', status: 'PUBLISHED', listing: { listingId: '110555000999', listingStatus: 'ACTIVE' } };
  const NOT_LIVE = { offerId: 'off-1', status: 'UNPUBLISHED' };
  /** eBay's side of that offer: what GET /offer says, and how a withdraw is answered. */
  function offerOnEbay(state: () => unknown, withdraw: () => Response = () => ebayError(400, 25002, 'The listing cannot be ended.')) {
    onEbay((c) => {
      if (c.method === 'GET' && c.path === '/sell/inventory/v1/offer') return json({ offers: [state()] });
      if (c.method === 'POST' && /\/offer\/[^/]+\/withdraw$/.test(c.path)) return withdraw();
      return undefined;
    });
  }

  it('a retry on an offer that is already live records it without rewriting eBay’s quantity', async () => {
    const { token } = await loginAs(ALEX);
    const { id } = await halfPublished(token);
    publishAnswers({ offers: [LIVE] });
    const r = await api('POST', `/api/ebay/listings/${id}/publish`, { token, env: EBAY_ENV });
    expect(r.status).toBe(200);
    expect(await listing(id)).toMatchObject({ status: 'Listed', ebay_offer_id: 'off-1', ebay_item_id: '110555000999' });
    // The inventory item carries the quantity: rewriting it would put units
    // eBay sold since back on sale.
    expect(called('PUT', /inventory_item/)).toHaveLength(0);
    expect(called('PUT', /\/offer\//)).toHaveLength(0);
    expect(called('POST', /\/publish$/)).toHaveLength(0);
  });

  it('a first publish still goes through when eBay answers an unknown SKU with a request error', async () => {
    const { token } = await loginAs(ALEX);
    const { id } = await queuedListing(token);
    publishAnswers();
    let known = false;
    onEbay((c) => {
      if (c.method === 'PUT' && c.path.startsWith('/sell/inventory/v1/inventory_item/')) { known = true; return noContent(); }
      if (c.method === 'GET' && c.path === '/sell/inventory/v1/offer' && !known) return ebayError(400, 25702, 'SKU could not be found.');
      return undefined;
    });
    expect((await api('POST', `/api/ebay/listings/${id}/publish`, { token, env: EBAY_ENV })).status).toBe(200);
    expect(await listing(id)).toMatchObject({ status: 'Listed', ebay_offer_id: 'off-1' });
  });

  it('cancelling a listing whose publish reached eBay takes it down first', async () => {
    const { token } = await loginAs(ALEX);
    const a = await halfPublished(token);
    const end = () => api<{ alreadyEnded: boolean }>('POST', `/api/ebay/listings/${a.id}/end`, {
      token, env: EBAY_ENV, body: { reason: 'cancelled' } });
    let withdraw = () => ebayError(400, 25002, 'The listing cannot be ended.');
    let state: unknown = LIVE;
    offerOnEbay(() => state, () => withdraw());

    // Live, and eBay won't take it down: the ERP keeps holding the units.
    expect((await end()).status).toBe(422);
    expect((await listing(a.id)).status).toBe('Queued');
    expect(await pickerQty(token, a.lineId)).toBe(a.lotQty - 2);

    withdraw = () => json({ listingId: '110555000999' });
    const ok = await end();
    expect(ok.status).toBe(200);
    expect(ok.body.alreadyEnded).toBe(false);
    expect(called('POST', '/sell/inventory/v1/offer/off-1/withdraw')).toHaveLength(2);
    expect((await listing(a.id)).status).toBe('Ended');
    expect((await events(a.id, 'ended'))[0].detail).toMatchObject({ ebayWithdrawn: true, reason: 'cancelled' });
    expect(await pickerQty(token, a.lineId)).toBe(a.lotQty);

    // Never published: eBay refuses the withdraw, and there is nothing to take down.
    const b = await halfPublished(token);
    state = NOT_LIVE;
    offerOnEbay(() => state);
    const moot = await api<{ alreadyEnded: boolean }>('POST', `/api/ebay/listings/${b.id}/end`, {
      token, env: EBAY_ENV, body: { reason: 'cancelled' } });
    expect(moot.status).toBe(200);
    expect(moot.body.alreadyEnded).toBe(true);
    expect((await listing(b.id)).status).toBe('Ended');
  });

  it('a listing that is live on eBay can’t be split', async () => {
    const { token } = await loginAs(ALEX);
    const a = await halfPublished(token);
    const split = (id: string) => api<{ error: string; newIds: string[] }>('POST', `/api/ebay/listings/${id}/split`, {
      token, env: EBAY_ENV, body: { parts: [{ qty: 1, listPrice: 40 }, { qty: 1, listPrice: 50 }] } });
    let state: unknown = LIVE;
    offerOnEbay(() => state);
    const live = await split(a.id);
    expect(live.status).toBe(409);
    expect(live.body.error).toContain('already live');
    expect((await listing(a.id)).qty).toBe(2);

    state = NOT_LIVE;
    expect((await split(a.id)).status).toBe(201);

    // With no offer id nothing ever reached eBay, so eBay isn't asked.
    const b = await queuedListing(token);
    calls = [];
    expect((await split(b.id)).status).toBe(201);
    expect(calls).toHaveLength(0);
  });

  it('posting by hand after a failed publish keeps the offer only if eBay published it as that item', async () => {
    const { token } = await loginAs(ALEX);
    const link = (id: string, ebayItemId: string, ebay: Partial<Env> | null = EBAY_ENV) =>
      api<{ error: string; status: string }>('PATCH', `/api/ebay/listings/${id}`, {
        token, env: ebay ?? undefined, body: { ebayItemId } });
    let state: unknown = LIVE;

    // Live as another item: that one is the listing, and Publish records it.
    const a = await halfPublished(token);
    offerOnEbay(() => state);
    const other = await link(a.id, '110555000111');
    expect(other.status).toBe(409);
    expect(other.body.error).toContain('110555000999');
    expect(await listing(a.id)).toMatchObject({ status: 'Queued', ebay_offer_id: 'off-1' });

    // Live as the item pasted: the offer is that item, and stays.
    expect((await link(a.id, '110555000999')).status).toBe(200);
    expect(await listing(a.id)).toMatchObject({ status: 'Listed', ebay_offer_id: 'off-1', ebay_item_id: '110555000999' });

    // Never published: the hand-posted item is not that offer.
    const b = await halfPublished(token);
    state = NOT_LIVE;
    offerOnEbay(() => state);
    expect((await link(b.id, '110555000333')).status).toBe(200);
    expect(await listing(b.id)).toMatchObject({ status: 'Listed', ebay_offer_id: null, ebay_item_id: '110555000333' });
    expect((await events(b.id, 'edited'))[0].detail).toMatchObject({ droppedOfferId: 'off-1' });

    // eBay can't be asked: the earlier publish may be live, so the link waits
    // and the offer stays for End to withdraw.
    const c = await halfPublished(token);
    calls = [];
    const unasked = await link(c.id, '110555000444', null);
    expect(unasked.status).toBeGreaterThanOrEqual(400);
    expect(unasked.body.error).toContain('earlier publish');
    expect(calls).toHaveLength(0);
    expect(await listing(c.id)).toMatchObject({ status: 'Queued', ebay_offer_id: 'off-1' });
  });

  it('linking a live listing to another item waits until eBay no longer sells the old one', async () => {
    const { token } = await loginAs(ALEX);
    const relink = (id: string, body: Record<string, unknown>, ebay: Partial<Env> | null = EBAY_ENV) =>
      api<{ error: string; status: string }>('PATCH', `/api/ebay/listings/${id}`, { token, env: ebay ?? undefined, body });
    onEbay((c) => (c.path === '/sell/inventory/v1/bulk_update_price_quantity'
      ? json({ responses: [{ offerId: 'off-9', statusCode: 200 }] }) : undefined));
    const asItem = (listingId: string, listingStatus = 'ACTIVE') =>
      ({ offerId: 'off-9', status: 'PUBLISHED', listing: { listingId, listingStatus } });

    // Still for sale as the old item: refused, and nothing changes, so End
    // still takes that item down.
    const a = await listedListing(token, 1);
    await getTestDb()`UPDATE ebay_listings SET ebay_recheck = TRUE WHERE id = ${a.id}`;
    let state: unknown = asItem('110555000999');
    offerOnEbay(() => state);
    calls = [];
    const live = await relink(a.id, { ebayItemId: '110555000111', listPrice: 39 });
    expect(live.status).toBe(409);
    expect(live.body.error).toContain('still live on eBay as item 110555000999');
    expect(await listing(a.id)).toMatchObject({
      status: 'Listed', ebay_offer_id: 'off-9', ebay_item_id: '110555000999', ebay_recheck: true,
    });
    expect(called('POST', '/sell/inventory/v1/bulk_update_price_quantity')).toHaveLength(0);

    // eBay can't be asked: it can't say the old item is down, so the link stays.
    calls = [];
    expect((await relink(a.id, { ebayItemId: '110555000111' }, null)).status).toBe(503);
    expect(calls).toHaveLength(0);
    expect(await listing(a.id)).toMatchObject({ ebay_offer_id: 'off-9', ebay_item_id: '110555000999' });

    // Ended on eBay (by the seller, or by eBay itself): the offer is no longer
    // the item, and goes; the price edit riding along is not sent to it.
    for (const [ended, n] of [['ENDED', 6], ['EBAY_ENDED', 5]] as const) {
      const x = await listedListing(token, 1, n);
      await getTestDb()`UPDATE ebay_listings SET ebay_recheck = TRUE WHERE id = ${x.id}`;
      state = { ...asItem(`11055500099${n}`, ended), offerId: `off-${n}` };
      calls = [];
      const newItem = `11055500011${n}`;
      expect((await relink(x.id, { ebayItemId: newItem, listPrice: 39 })).status).toBe(200);
      expect(called('GET', '/sell/inventory/v1/offer')).toHaveLength(1);
      expect(await listing(x.id)).toMatchObject({
        status: 'Listed', ebay_offer_id: null, ebay_item_id: newItem, ebay_recheck: false,
      });
      expect(Number((await listing(x.id)).list_price)).toBe(39);
      expect(called('POST', '/sell/inventory/v1/bulk_update_price_quantity')).toHaveLength(0);
      expect((await events(x.id, 'edited'))[0].detail).toMatchObject({ droppedOfferId: `off-${n}` });
      expect((await events(x.id, 'edited'))[0].detail.ebayRepriced).toBeUndefined();
    }

    // Published as the item pasted: the offer is that item, stays, and is repriced.
    const b = await listedListing(token, 1, 8);
    await getTestDb()`UPDATE ebay_listings SET ebay_offer_id = 'off-9' WHERE id = ${b.id}`;
    state = asItem('110555000222');
    calls = [];
    expect((await relink(b.id, { ebayItemId: '110555000222', listPrice: 41 })).status).toBe(200);
    expect(await listing(b.id)).toMatchObject({ ebay_offer_id: 'off-9', ebay_item_id: '110555000222' });
    expect(called('POST', '/sell/inventory/v1/bulk_update_price_quantity')).toHaveLength(1);
    expect((await events(b.id, 'edited'))[0].detail).toMatchObject({ ebayRepriced: true });
    expect((await events(b.id, 'edited'))[0].detail.droppedOfferId).toBeUndefined();

    // Other edits on a live listing never ask eBay about the offer.
    calls = [];
    expect((await relink(b.id, { notes: 'shelf C' })).status).toBe(200);
    expect(called('GET', '/sell/inventory/v1/offer')).toHaveLength(0);
  });

  it('a live listing that lost its offer gets it back when its own item is pasted again', async () => {
    const { token } = await loginAs(ALEX);
    const relink = (id: string, ebayItemId: string) =>
      api<{ error: string }>('PATCH', `/api/ebay/listings/${id}`, { token, env: EBAY_ENV, body: { ebayItemId } });
    const a = await listedListing(token, 1);
    await getTestDb()`UPDATE ebay_listings SET ebay_offer_id = NULL, ebay_item_id = '110555000111' WHERE id = ${a.id}`;
    offerOnEbay(() => ({ offerId: 'off-9', status: 'PUBLISHED', listing: { listingId: '110555000999', listingStatus: 'ACTIVE' } }));

    // Another item: the SKU's offer is not it, so nothing is adopted.
    expect((await relink(a.id, '110555000333')).status).toBe(200);
    expect(await listing(a.id)).toMatchObject({ ebay_offer_id: null, ebay_item_id: '110555000333' });

    // Its own item again: the offer comes back, and End withdraws it.
    expect((await relink(a.id, '110555000999')).status).toBe(200);
    expect(await listing(a.id)).toMatchObject({ ebay_offer_id: 'off-9', ebay_item_id: '110555000999' });
    expect((await events(a.id, 'edited')).at(-1)!.detail).toMatchObject({ adoptedOfferId: 'off-9' });
  });

  it('publish refuses when the listing changed between its two halves', async () => {
    const { token } = await loginAs(ALEX);
    const { id } = await queuedListing(token, 2, 45);
    publishAnswers();
    const db = getTestDb();
    const ctx = await requireEbay(env, db);
    const prepared = await db.begin((tx) => prepareOfferTx(tx, ctx, id));
    expect(prepared).toMatchObject({ offerId: 'off-1', qty: 2, price: 45, liveItemId: null });
    // The offer on eBay is for $45; the listing now says $50.
    expect((await api('PATCH', `/api/ebay/listings/${id}`, { token, env: EBAY_ENV, body: { listPrice: 50 } })).status).toBe(200);
    const [{ id: actor }] = await db<{ id: string }[]>`SELECT id FROM users WHERE email = ${ALEX}`;
    const second = db.begin((tx) => publishPreparedTx(tx, ctx, id, actor, prepared));
    await expect(second).rejects.toBeInstanceOf(PublishRefusal);
    await expect(second).rejects.toMatchObject({ status: 409 });
    expect(called('POST', /\/publish$/)).toHaveLength(0);
    expect((await listing(id)).status).toBe('Queued');
  });

  /** eBay as an account that has no offer for the listing: its own was made by another account. */
  function noSuchOffer() {
    onEbay((c) => {
      if (c.method === 'POST' && /\/offer\/[^/]+\/withdraw$/.test(c.path)) return ebayError(404, 25713, 'This Offer is not available.');
      if (c.method === 'GET' && c.path === '/sell/inventory/v1/offer') return ebayError(404, 25713, 'This Offer is not available.');
      return undefined;
    });
  }
  const endWith = (token: string, id: string, body: Record<string, unknown>) =>
    api<{ error: string }>('POST', `/api/ebay/listings/${id}/end`, { token, env: EBAY_ENV, body });

  it('an offer the connected account doesn’t have is not “already ended”', async () => {
    const { token } = await loginAs(ALEX);
    const a = await listedListing(token);
    noSuchOffer();
    const r = await endWith(token, a.id, { reason: 'no_buyer' });
    expect(r.status).toBe(409);
    expect(r.body.error).toContain('no offer for this listing');
    expect((await listing(a.id)).status).toBe('Listed');
    expect(await pickerQty(token, a.lineId)).toBe(a.lotQty - 3);
  });

  it('a manager ends it in the ERP only, with a note', async () => {
    const { token } = await loginAs(ALEX);
    const { token: op } = await loginAs(EBAY);
    const a = await listedListing(token);
    noSuchOffer();
    expect((await endWith(op, a.id, { reason: 'other', forceLocal: true, note: 'gone' })).status).toBe(403);
    expect((await endWith(token, a.id, { reason: 'other', forceLocal: true })).status).toBe(400);
    expect((await listing(a.id)).status).toBe('Listed');

    const ok = await endWith(token, a.id, { reason: 'other', forceLocal: true, note: 'ended in Seller Hub on the old account' });
    expect(ok.status).toBe(200);
    expect((await listing(a.id)).status).toBe('Ended');
    expect((await events(a.id, 'ended'))[0].detail).toMatchObject({ forcedLocal: true, ebayWithdrawn: false, returnedQty: 3 });
    expect(await pickerQty(token, a.lineId)).toBe(a.lotQty);
  });

  it('after Disconnect a published listing can still be ended by a manager', async () => {
    const { token } = await loginAs(ALEX);
    const { token: op } = await loginAs(EBAY);
    const a = await listedListing(token);
    expect((await api('DELETE', '/api/ebay/connection', { token, env: EBAY_ENV })).status).toBe(200);
    calls = [];

    for (const t of [token, op]) {
      const plain = await endWith(t, a.id, { reason: 'no_buyer' });
      expect(plain.status).toBe(409);
      expect(plain.body.error).toContain('in the ERP only');
    }
    expect((await listing(a.id)).status).toBe('Listed');
    expect((await endWith(token, a.id, { reason: 'no_buyer', forceLocal: true, note: 'ended by hand on eBay' })).status).toBe(200);
    expect((await listing(a.id)).status).toBe('Ended');
    expect((await events(a.id, 'ended'))[0].detail).toMatchObject({ forcedLocal: true, ebayWithdrawn: false });
    expect(await pickerQty(token, a.lineId)).toBe(a.lotQty);
    expect(calls).toHaveLength(0);
  });

  it('forceLocal never skips eBay while eBay can be asked', async () => {
    const { token } = await loginAs(ALEX);
    const a = await listedListing(token);
    const b = await listedListing(token, 3, 8);
    let withdraw = () => json({ listingId: '110555000999' });
    onEbay((c) => {
      if (c.method === 'POST' && /\/offer\/[^/]+\/withdraw$/.test(c.path)) return withdraw();
      if (c.method === 'GET' && c.path === '/sell/inventory/v1/offer') {
        return json({ offers: [{ offerId: 'off-8', status: 'PUBLISHED', listing: { listingId: '110555000998', listingStatus: 'ACTIVE' } }] });
      }
      return undefined;
    });
    const ok = await endWith(token, a.id, { reason: 'other', forceLocal: true, note: 'x' });
    expect(ok.status).toBe(200);
    expect(called('POST', '/sell/inventory/v1/offer/off-9/withdraw')).toHaveLength(1);
    const [ev] = await events(a.id, 'ended');
    expect(ev.detail).toMatchObject({ ebayWithdrawn: true });
    expect(ev.detail).not.toHaveProperty('forcedLocal');

    // Live, and eBay refuses to take it down: forceLocal doesn't end it either.
    withdraw = () => ebayError(400, 25002, 'The listing cannot be ended.');
    expect((await endWith(token, b.id, { reason: 'other', forceLocal: true, note: 'x' })).status).toBe(422);
    expect((await listing(b.id)).status).toBe('Listed');
    expect(await pickerQty(token, b.lineId)).toBe(b.lotQty - 3);
  });

  it('the connection says how many published listings it carries', async () => {
    const { token } = await loginAs(ALEX);
    await listedListing(token);
    await listedListing(token, 3, 8);
    const hand = await listedListing(token, 3, 7);
    await getTestDb()`UPDATE ebay_listings SET ebay_offer_id = NULL WHERE id = ${hand.id}`;
    const card = await api<{ publishedListings: number }>('GET', '/api/ebay/connection', { token, env: EBAY_ENV });
    expect(card.body.publishedListings).toBe(2);
  });

  it('ending a listing whose offer is out of stock succeeds', async () => {
    const { token } = await loginAs(ALEX);
    const a = await listedListing(token);
    onEbay((c) => {
      if (c.method === 'POST' && c.path === '/sell/inventory/v1/offer/off-9/withdraw') return ebayError(409, 25002, 'The listing cannot be ended.');
      if (c.method === 'GET' && c.path === '/sell/inventory/v1/offer') {
        return json({ offers: [{ offerId: 'off-9', status: 'PUBLISHED', listing: { listingId: '110555000999', listingStatus: 'OUT_OF_STOCK' } }] });
      }
      return undefined;
    });
    const r = await api<{ alreadyEnded: boolean }>('POST', `/api/ebay/listings/${a.id}/end`, { token, env: EBAY_ENV, body: { reason: 'no_buyer' } });
    expect(r.status).toBe(200);
    expect(r.body.alreadyEnded).toBe(true);
    expect((await listing(a.id)).status).toBe('Ended');
  });

  it('ending a listing eBay won’t withdraw because it isn’t listed succeeds', async () => {
    const { token } = await loginAs(ALEX);
    const a = await listedListing(token);
    onEbay((c) => {
      if (c.method === 'POST' && c.path === '/sell/inventory/v1/offer/off-9/withdraw') return ebayError(400, 25002, 'The listing cannot be ended.');
      if (c.method === 'GET' && c.path === '/sell/inventory/v1/offer') {
        return json({ offers: [{ offerId: 'off-9', status: 'PUBLISHED', listing: { listingId: '110555000999', listingStatus: 'NOT_LISTED' } }] });
      }
      return undefined;
    });
    const r = await api<{ alreadyEnded: boolean }>('POST', `/api/ebay/listings/${a.id}/end`, { token, env: EBAY_ENV, body: { reason: 'no_buyer' } });
    expect(r.status).toBe(200);
    expect(r.body.alreadyEnded).toBe(true);
    expect((await listing(a.id)).status).toBe('Ended');
  });

  it('ending a listing eBay itself ended succeeds without a withdraw eBay accepts', async () => {
    const { token } = await loginAs(ALEX);
    const a = await listedListing(token);
    onEbay((c) => {
      if (c.method === 'POST' && c.path === '/sell/inventory/v1/offer/off-9/withdraw') return ebayError(400, 25002, 'The listing cannot be ended.');
      if (c.method === 'GET' && c.path === '/sell/inventory/v1/offer') {
        return json({ offers: [{ offerId: 'off-9', status: 'PUBLISHED', listing: { listingId: '110555000999', listingStatus: 'EBAY_ENDED' } }] });
      }
      return undefined;
    });
    const r = await api<{ alreadyEnded: boolean }>('POST', `/api/ebay/listings/${a.id}/end`, { token, env: EBAY_ENV, body: { reason: 'no_buyer' } });
    expect(r.status).toBe(200);
    expect(r.body.alreadyEnded).toBe(true);
    expect((await listing(a.id)).status).toBe('Ended');
  });

  it('a request eBay rejects is a 422 with eBay’s errors; the eBay role may publish, a purchaser may not', async () => {
    const { token } = await loginAs(ALEX);
    const { token: operator } = await loginAs(EBAY);
    const { token: purchaser } = await loginAs(MARCUS);
    const { id } = await queuedListing(token);
    publishAnswers();
    onEbay((c) => (c.method === 'POST' && c.path === '/sell/inventory/v1/offer'
      ? ebayError(400, 25709, 'Invalid value for categoryId.') : undefined));
    const bad = await api<{ ebay: { errorId: number }[] }>('POST', `/api/ebay/listings/${id}/publish`, { token: operator, env: EBAY_ENV });
    expect(bad.status).toBe(422);
    expect(bad.body.ebay[0].errorId).toBe(25709);

    expect((await api('POST', `/api/ebay/listings/${id}/publish`, { token: purchaser, env: EBAY_ENV })).status).toBe(403);

    handlers = handlers.slice(1);
    const ok = await api('POST', `/api/ebay/listings/${id}/publish`, { token: operator, env: EBAY_ENV });
    expect(ok.status).toBe(200);
  });

  it('refuses to publish without a connection or a default policy', async () => {
    const { token } = await loginAs(ALEX);
    const { id } = await queuedListing(token);
    await getTestDb()`UPDATE ebay_connection SET return_policy_id = NULL`;
    onEbay((c) => {
      if (c.path === '/sell/inventory/v1/location') return json({ locations: [{ merchantLocationKey: 'denver' }] });
      if (c.path === '/sell/account/v1/fulfillment_policy') return json({ fulfillmentPolicies: [{ fulfillmentPolicyId: 'fp-1' }] });
      if (c.path === '/sell/account/v1/payment_policy') return json({ paymentPolicies: [{ paymentPolicyId: 'pp-1' }] });
      if (c.path === '/sell/account/v1/return_policy') return json({ returnPolicies: [] });
      return undefined;
    });
    const r = await api<{ error: string }>('POST', `/api/ebay/listings/${id}/publish`, { token, env: EBAY_ENV });
    expect(r.status).toBe(409);
    expect(r.body.error).toContain('returnPolicyId');

    await getTestDb()`DELETE FROM ebay_connection`;
    const none = await api<{ error: string }>('POST', `/api/ebay/listings/${id}/publish`, { token, env: EBAY_ENV });
    expect(none.status).toBe(409);
    expect(none.body.error).toMatch(/not connected/);
  });

  it('ending a published listing withdraws it on eBay first; if eBay refuses and it is live, so does the ERP', async () => {
    const { token } = await loginAs(ALEX);
    const a = await listedListing(token);
    let withdrawAnswer = () => ebayError(400, 25002, 'The listing cannot be ended.');
    let offerState = { status: 'PUBLISHED', listing: { listingId: '110555000999', listingStatus: 'ACTIVE' } };
    onEbay((c) => {
      if (c.method === 'POST' && c.path === '/sell/inventory/v1/offer/off-9/withdraw') return withdrawAnswer();
      if (c.method === 'GET' && c.path === '/sell/inventory/v1/offer') return json({ offers: [{ offerId: 'off-9', ...offerState }] });
      return undefined;
    });

    const refused = await api<{ ebay: unknown[] }>('POST', `/api/ebay/listings/${a.id}/end`, {
      token, env: EBAY_ENV, body: { reason: 'no_buyer' } });
    expect(refused.status).toBe(422);
    expect(refused.body.ebay).toHaveLength(1);
    expect((await listing(a.id)).status).toBe('Listed');

    // Already down on eBay: the refusal is moot and the ERP ends it.
    offerState = { status: 'PUBLISHED', listing: { listingId: '110555000999', listingStatus: 'ENDED' } };
    const moot = await api('POST', `/api/ebay/listings/${a.id}/end`, { token, env: EBAY_ENV, body: { reason: 'no_buyer' } });
    expect(moot.status).toBe(200);
    expect((await listing(a.id)).status).toBe('Ended');

    // The ordinary case.
    calls = [];
    withdrawAnswer = () => json({ listingId: '110555000999' });
    await getTestDb()`UPDATE ebay_listings SET status = 'Listed', end_reason = NULL, end_note = NULL, ended_at = NULL WHERE id = ${a.id}`;
    const ok = await api('POST', `/api/ebay/listings/${a.id}/end`, { token, env: EBAY_ENV, body: { reason: 'no_buyer' } });
    expect(ok.status).toBe(200);
    expect(called('POST', '/sell/inventory/v1/offer/off-9/withdraw')).toHaveLength(1);
    expect((await listing(a.id)).status).toBe('Ended');
  });

  it('a price change on a published listing is revised on eBay, and an eBay refusal keeps the old price', async () => {
    const { token } = await loginAs(ALEX);
    const a = await listedListing(token);
    let answer = () => json({ responses: [{ offerId: 'off-9', sku: `RS-${a.id}`, statusCode: 200 }] });
    onEbay((c) => (c.path === '/sell/inventory/v1/bulk_update_price_quantity' ? answer() : undefined));

    const ok = await api('PATCH', `/api/ebay/listings/${a.id}`, { token, env: EBAY_ENV, body: { listPrice: 39.5 } });
    expect(ok.status).toBe(200);
    const sent = called('POST', '/sell/inventory/v1/bulk_update_price_quantity')[0].body;
    expect(sent).toEqual({ requests: [{ sku: `RS-${a.id}`, offers: [{ offerId: 'off-9', price: { value: '39.50', currency: 'USD' } }] }] });
    expect(Number((await listing(a.id)).list_price)).toBe(39.5);

    answer = () => json({ responses: [{ offerId: 'off-9', statusCode: 400, errors: [{ errorId: 25017, message: 'Price too low.' }] }] });
    const no = await api<{ ebay: { message: string }[] }>('PATCH', `/api/ebay/listings/${a.id}`, {
      token, env: EBAY_ENV, body: { listPrice: 0.5 } });
    expect(no.status).toBe(422);
    expect(no.body.ebay[0].message).toBe('Price too low.');
    expect(Number((await listing(a.id)).list_price)).toBe(39.5);

    // A note edit never calls eBay.
    calls = [];
    expect((await api('PATCH', `/api/ebay/listings/${a.id}`, { token, env: EBAY_ENV, body: { notes: 'shelf B' } })).status).toBe(200);
    expect(calls).toHaveLength(0);
  });
});

describe('eBay order sync', () => {
  beforeEach(async () => { await resetDb(); await connect(); });

  function order(listingId: string, over: Record<string, unknown> = {}) {
    return {
      orderId: '12-34567-89012', creationDate: '2026-11-20T10:00:00.000Z', lastModifiedDate: '2026-11-20T10:05:00.000Z',
      orderFulfillmentStatus: 'NOT_STARTED', orderPaymentStatus: 'PAID',
      cancelStatus: { cancelState: 'NONE_REQUESTED' }, buyer: { username: 'buyer1' },
      totalMarketplaceFee: { value: '5.20', currency: 'USD' },
      lineItems: [{
        lineItemId: '10055', sku: `RS-${listingId}`, legacyItemId: '110555000999', quantity: 2,
        lineItemCost: { value: '80.00', currency: 'USD' }, total: { value: '86.00', currency: 'USD' },
      }],
      ...over,
    };
  }
  let orders: unknown[] = [];
  beforeEach(() => {
    orders = [];
    onEbay((c) => (c.path === '/sell/fulfillment/v1/order'
      ? json({ orders, total: orders.length, offset: 0, limit: 200 }) : undefined));
  });
  const sales = async (id: string) => getTestDb()<{ id: string; status: string; qty: number; unit_price: string; fees: string }[]>`
    SELECT id, status, qty, unit_price, fees FROM ebay_sales WHERE listing_id = ${id} ORDER BY created_at`;

  it('raises a Detected sale once however often it runs, and advances the cursor', async () => {
    const { token } = await loginAs(ALEX);
    const a = await listedListing(token);
    orders = [order(a.id)];

    const first = await syncEbayOrders(env);
    expect(first).toMatchObject({ ordersSeen: 1, matched: 1, newSales: 1 });
    const second = await syncEbayOrders(env);
    expect(second).toMatchObject({ ordersSeen: 1, matched: 1, newSales: 0 });
    const rows = await sales(a.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'Detected', qty: 2 });
    expect(Number(rows[0].unit_price)).toBe(40);
    expect(Number(rows[0].fees)).toBe(5.2);
    // Nothing becomes a sell order on its own.
    expect((await getTestDb()`SELECT 1 FROM ebay_sales WHERE sell_order_id IS NOT NULL`).length).toBe(0);
    expect((await listing(a.id)).status).toBe('Listed');

    const [conn] = await getTestDb()<{ sync_cursor: Date; last_result: { newSales: number }; last_error: string | null }[]>`
      SELECT sync_cursor, last_result, last_error FROM ebay_connection`;
    expect(conn.sync_cursor).not.toBeNull();
    expect(conn.last_result.newSales).toBe(0);
    expect(conn.last_error).toBeNull();

    // The second run read from the first run's cursor, less the overlap.
    const filters = called('GET', '/sell/fulfillment/v1/order').map(c => c.query.get('filter'));
    expect(filters).toHaveLength(2);
    expect(filters[0]).not.toBe(filters[1]);
  });

  it('a cancelled order dismisses a Detected sale, and only flags a Confirmed one', async () => {
    const { token } = await loginAs(ALEX);
    const a = await listedListing(token, 5);
    const b = await listedListing(token, 3, 8);
    orders = [
      order(a.id),
      order(b.id, {
        orderId: '12-00000-00002',
        lineItems: [{ ...order(b.id).lineItems[0], lineItemId: '20077', legacyItemId: '110555000998', quantity: 1 }],
      }),
    ];
    await syncEbayOrders(env);
    const [saleB] = await sales(b.id);
    const confirmed = await api('POST', `/api/ebay/sales/${saleB.id}/confirm`, { token, env: EBAY_ENV });
    expect(confirmed.status).toBe(200);

    orders = orders.map(o => ({ ...(o as object), cancelStatus: { cancelState: 'CANCELED' } }));
    const r = await syncEbayOrders(env);
    expect(r.dismissed).toBe(1);
    expect((await sales(a.id))[0].status).toBe('Dismissed');
    expect((await sales(b.id))[0].status).toBe('Confirmed');
    expect(r.flags).toEqual([expect.objectContaining({ saleId: saleB.id, listingId: b.id, reason: 'cancelled_after_confirm' })]);
    const [ev] = await getTestDb()<{ note: string; actor_id: string | null }[]>`
      SELECT note, actor_id FROM ebay_listing_events WHERE listing_id = ${a.id} AND kind = 'sale_dismissed'`;
    expect(ev).toMatchObject({ note: 'cancelled on eBay', actor_id: null });

    // The flag outlives the run that saw it, until the sale stops being Confirmed.
    orders = [];
    expect((await syncEbayOrders(env)).flags.map(f => f.saleId)).toEqual([saleB.id]);
  });

  it('a sale the operator marked by hand with its order # takes the line item instead of a second copy', async () => {
    const { token } = await loginAs(ALEX);
    const a = await listedListing(token, 5);
    const manual = await api('POST', `/api/ebay/listings/${a.id}/sales`, {
      token, body: { qty: 2, unitPrice: 40, ebayOrderId: '12-34567-89012' } });
    expect(manual.status).toBe(201);
    orders = [order(a.id)];
    const r = await syncEbayOrders(env);
    expect(r).toMatchObject({ newSales: 0, linkedManual: 1 });
    const rows = await getTestDb()<{ status: string; ebay_line_item_id: string }[]>`
      SELECT status, ebay_line_item_id FROM ebay_sales WHERE listing_id = ${a.id}`;
    expect(rows).toEqual([{ status: 'Confirmed', ebay_line_item_id: '10055' }]);
  });

  it('a failed run keeps the cursor and records eBay’s error', async () => {
    const { token } = await loginAs(ALEX);
    await listedListing(token);
    handlers.unshift((c) => (c.path === '/sell/fulfillment/v1/order' ? ebayError(500, 10001, 'Internal error from eBay.') : undefined));
    await expect(syncEbayOrders(env)).rejects.toThrow(/Internal error from eBay/);
    const [conn] = await getTestDb()<{ sync_cursor: Date | null; last_error: string }[]>`SELECT sync_cursor, last_error FROM ebay_connection`;
    expect(conn.sync_cursor).toBeNull();
    expect(conn.last_error).toContain('Internal error from eBay.');

    const via = await api<{ ebay: unknown[] }>('POST', '/api/ebay/sync', { token, env: EBAY_ENV });
    expect(via.status).toBe(502);
    expect(via.body.ebay).toHaveLength(1);
  });

  it('two runs never overlap: one holding the advisory lock makes the other skip', async () => {
    const { token } = await loginAs(ALEX);
    const db = getTestDb();
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    const holder = db.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${EBAY_SYNC_LOCK}, 0))`;
      await held;
    });
    for (let i = 0; i < 100; i++) {
      const [{ n }] = await db<{ n: number }[]>`
        SELECT COUNT(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND granted`;
      if (n > 0) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(await syncEbayOrders(env)).toMatchObject({ skipped: 'busy' });
    const now = await api<{ error: string }>('POST', '/api/ebay/sync', { token, env: EBAY_ENV });
    expect(now.status).toBe(409);
    expect(called('GET', '/sell/fulfillment/v1/order')).toHaveLength(0);
    release();
    await holder;

    const ok = await api<{ result: { skipped?: string } }>('POST', '/api/ebay/sync', { token, env: EBAY_ENV });
    expect(ok.status).toBe(200);
    expect(ok.body.result.skipped).toBeUndefined();
  });

  // ── Sales on listings that are no longer live ──────────────────────────────

  const one = (listingId: string, quantity: number, over: Record<string, unknown> = {}) => order(listingId, {
    lineItems: [{ ...order(listingId).lineItems[0], quantity, lineItemCost: { value: (40 * quantity).toFixed(2), currency: 'USD' } }],
    ...over,
  });
  /** A hand-linked listing (no offer), so ending it never asks eBay. */
  async function handLinked(token: string, qty: number, lotMin = qty) {
    const a = await listedListing(token, qty, 9, lotMin);
    await getTestDb()`UPDATE ebay_listings SET ebay_offer_id = NULL WHERE id = ${a.id}`;
    return a;
  }
  const endByHand = async (token: string, id: string) =>
    expect((await api('POST', `/api/ebay/listings/${id}/end`, { token, body: { reason: 'no_buyer' } })).status).toBe(200);
  // qty less the confirmed sales: what a relisted listing would hold again.
  const remainder = async (id: string) => (await getTestDb()<{ n: number }[]>`
    SELECT el.qty - COALESCE((SELECT SUM(qty) FROM ebay_sales WHERE listing_id = el.id AND status = 'Confirmed'), 0)::int AS n
    FROM ebay_listings el WHERE el.id = ${id}`)[0].n;

  it('a sale detected after the listing ended confirms from the lot’s free stock', async () => {
    const { token } = await loginAs(ALEX);
    const a = await handLinked(token, 3);
    await endByHand(token, a.id);
    expect(await pickerQty(token, a.lineId)).toBe(a.lotQty);
    orders = [one(a.id, 1)];
    await syncEbayOrders(env);
    const [sale] = await sales(a.id);
    expect(sale.status).toBe('Detected');

    const r = await confirmSale(token, sale.id);
    expect(r.status).toBe(200);
    expect(r.body.listingStatus).toBe('Ended');
    expect(await listing(a.id)).toMatchObject({ status: 'Ended', sold_out_at: null, qty: 3 });
    const [so] = await getTestDb()<{ status: string; qty: number }[]>`
      SELECT so.status, sol.qty FROM sell_orders so JOIN sell_order_lines sol ON sol.sell_order_id = so.id
      WHERE so.id = ${r.body.sellOrderId}`;
    expect(so).toEqual({ status: 'Awaiting payment', qty: 1 });
    expect(await pickerQty(token, a.lineId)).toBe(a.lotQty - 1);
    expect((await events(a.id, 'sale_confirmed'))[0].detail).toMatchObject({ afterEnd: true, listingStatus: 'Ended' });
    expect(await remainder(a.id)).toBeGreaterThanOrEqual(0);
  });

  it('…and is refused, naming the holder, when the lot’s units went elsewhere', async () => {
    const { token } = await loginAs(ALEX);
    const a = await handLinked(token, 3);
    await endByHand(token, a.id);
    orders = [one(a.id, 1)];
    await syncEbayOrders(env);
    const [sale] = await sales(a.id);

    // Someone else's sell order takes the whole lot while the sale waits.
    const [{ id: customerId }] = await getTestDb()<{ id: string }[]>`SELECT id FROM customers WHERE name <> 'eBay' LIMIT 1`;
    const other = await api<{ id: string }>('POST', '/api/sell-orders', {
      token, body: { customerId, lines: [{ inventoryId: a.lineId, category: 'RAM', label: 'x', qty: a.lotQty, unitPrice: 50 }] },
    });
    expect(other.status).toBe(201);
    expect((await api('POST', `/api/sell-orders/${other.body.id}/status`, { token, body: { to: 'Awaiting payment', note: 'a' } })).status).toBe(200);
    const [{ n: before }] = await getTestDb()<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM sell_orders`;

    const r = await confirmSale(token, sale.id);
    expect(r.status).toBe(409);
    expect(r.body.error).toContain(`sell order ${other.body.id}`);
    // Rolled back whole: the sale still waits and no order was half-made.
    expect((await sales(a.id))[0].status).toBe('Detected');
    const [{ n: after }] = await getTestDb()<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM sell_orders`;
    expect(after).toBe(before);
    expect(await pickerQty(token, a.lineId)).toBe(0);
  });

  it('a sale detected on a sold-out listing comes from the lot; the listing keeps its qty and stays Sold when it is undone', async () => {
    const { token } = await loginAs(ALEX);
    const a = await handLinked(token, 1, 4);
    expect((await markSold(token, a.id, 1, '12-11111-11111')).body.listingStatus).toBe('Sold');
    orders = [one(a.id, 1)];
    await syncEbayOrders(env);
    const [, sale] = await sales(a.id);
    const r = await confirmSale(token, sale.id);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ listingStatus: 'Sold', remaining: 0 });
    // The eBay item sold out and is gone: its qty stays what was listed.
    expect(await listing(a.id)).toMatchObject({ status: 'Sold', qty: 1 });
    expect((await events(a.id, 'sale_confirmed')).at(-1)!.detail).toMatchObject({ fromLotStock: 1, remaining: 0 });
    // Both units are on sell orders; a Sold listing holds nothing of its own.
    expect(await pickerQty(token, a.lineId)).toBe(a.lotQty - 2);
    const shown = await api<{ listing: { remaining: number; soldQty: number } }>('GET', `/api/ebay/listings/${a.id}`, { token });
    expect(shown.body.listing).toMatchObject({ remaining: 0, soldQty: 2 });

    // Undoing the late sale leaves nothing to offer, so the listing stays Sold
    // and the unit goes back to the lot.
    expect((await closeSellOrder(token, r.body.sellOrderId)).status).toBe(200);
    expect(await listing(a.id)).toMatchObject({ status: 'Sold', qty: 1, ebay_recheck: false });
    expect(await remainder(a.id)).toBe(0);
    expect(await pickerQty(token, a.lineId)).toBe(a.lotQty - 1);
    expect(await events(a.id, 'listed')).toHaveLength(0);
  });

  it('eBay selling more than the listing has left draws the rest from the lot', async () => {
    const { token } = await loginAs(ALEX);
    const a = await handLinked(token, 2, 5);
    orders = [one(a.id, 3)];
    await syncEbayOrders(env);
    const [sale] = await sales(a.id);
    const r = await confirmSale(token, sale.id);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ listingStatus: 'Sold', remaining: 0 });
    expect((await listing(a.id)).qty).toBe(3);
    expect(await pickerQty(token, a.lineId)).toBe(a.lotQty - 3);
    expect((await events(a.id, 'sale_confirmed'))[0].detail).toMatchObject({ fromLotStock: 1 });
  });

  it('a hand-typed sale still needs a live listing with enough left', async () => {
    const { token } = await loginAs(ALEX);
    const a = await handLinked(token, 2);
    const over = await markSold(token, a.id, 3, '12-22222-22222');
    expect(over.status).toBe(409);
    expect(over.body.error).toContain('only 2 left');
    await endByHand(token, a.id);
    const late = await markSold(token, a.id, 1, '12-22222-22222');
    expect(late.status).toBe(409);
    expect(late.body.error).toContain('takes no sales');
    expect(await sales(a.id)).toHaveLength(0);
  });

  it('a dismissed sale can be restored and then confirmed', async () => {
    const { token } = await loginAs(ALEX);
    const { token: op } = await loginAs(EBAY);
    const { token: purchaser } = await loginAs(MARCUS);
    const a = await handLinked(token, 3);
    orders = [one(a.id, 1)];
    await syncEbayOrders(env);
    const [sale] = await sales(a.id);
    const restore = (t: string) => api('POST', `/api/ebay/sales/${sale.id}/restore`, { token: t });

    expect((await restore(op)).status).toBe(409);
    expect((await api('POST', `/api/ebay/sales/${sale.id}/dismiss`, { token: op, body: {} })).status).toBe(200);
    const dismissed = await api<{ sales: { id: string }[] }>('GET', '/api/ebay/sales?status=Dismissed', { token: op });
    expect(dismissed.body.sales.map(x => x.id)).toEqual([sale.id]);
    expect((await restore(purchaser)).status).toBe(403);
    expect((await restore(op)).status).toBe(200);
    expect((await sales(a.id))[0].status).toBe('Detected');
    expect((await events(a.id, 'sale_detected')).at(-1)!.detail).toMatchObject({ saleId: sale.id, restored: true });
    // A sync that sees the same order again leaves the restored sale as it is.
    expect(await syncEbayOrders(env)).toMatchObject({ newSales: 0 });

    expect((await confirmSale(op, sale.id)).status).toBe(200);
    expect((await restore(op)).status).toBe(409);
    expect(await pickerQty(token, a.lineId)).toBe(a.lotQty - 3);
  });

  it('Mark sold refuses an order # the sync already reported or that is already recorded', async () => {
    const { token } = await loginAs(ALEX);
    const a = await handLinked(token, 5);
    orders = [one(a.id, 1)];
    await syncEbayOrders(env);
    const [sale] = await sales(a.id);

    const waiting = await markSold(token, a.id, 1, ' #12-34567-89012 ');
    expect(waiting.status).toBe(409);
    expect(waiting.body.error).toContain('confirm it under Sales to confirm');
    expect((await confirmSale(token, sale.id)).status).toBe(200);
    const recorded = await markSold(token, a.id, 1, '12-34567-89012');
    expect(recorded.status).toBe(409);
    expect(recorded.body.error).toContain('already recorded');
    expect(await sales(a.id)).toHaveLength(1);
    expect(await pickerQty(token, a.lineId)).toBe(a.lotQty - 5);
  });

  it('a dismissed sale whose order # was since recorded by hand can’t be restored', async () => {
    const { token } = await loginAs(ALEX);
    const a = await handLinked(token, 3);
    orders = [one(a.id, 1)];
    await syncEbayOrders(env);
    const [sale] = await sales(a.id);
    expect((await api('POST', `/api/ebay/sales/${sale.id}/dismiss`, { token, body: { note: 'wrong listing' } })).status).toBe(200);
    const queue = await api<{ sales: { id: string; dismissedReason: unknown }[] }>('GET', '/api/ebay/sales?status=Dismissed', { token });
    expect(queue.body.sales).toEqual([expect.objectContaining({ id: sale.id, dismissedReason: { note: 'wrong listing', via: null } })]);

    const hand = await markSold(token, a.id, 1, '12-34567-89012');
    expect(hand.status).toBe(201);
    const restored = await api<{ error: string }>('POST', `/api/ebay/sales/${sale.id}/restore`, { token });
    expect(restored.status).toBe(409);
    expect(restored.body.error).toContain(`already recorded on this listing as ${hand.body.sellOrderId}`);
    expect((await sales(a.id)).find(x => x.id === sale.id)!.status).toBe('Dismissed');
    expect(await pickerQty(token, a.lineId)).toBe(a.lotQty - 3);
  });

  it('a sale eBay cancelled can’t be restored', async () => {
    const { token } = await loginAs(ALEX);
    const a = await listedListing(token, 5);
    orders = [order(a.id)];
    await syncEbayOrders(env);
    orders = [order(a.id, { cancelStatus: { cancelState: 'CANCELED' } })];
    expect(await syncEbayOrders(env)).toMatchObject({ dismissed: 1 });
    const [sale] = await sales(a.id);
    expect(sale.status).toBe('Dismissed');

    const queue = await api<{ sales: { id: string; dismissedReason: unknown }[] }>('GET', '/api/ebay/sales?status=Dismissed', { token });
    expect(queue.body.sales).toEqual([expect.objectContaining({
      id: sale.id, dismissedReason: { note: 'cancelled on eBay', via: 'sync' },
    })]);
    const restored = await api<{ error: string }>('POST', `/api/ebay/sales/${sale.id}/restore`, { token });
    expect(restored.status).toBe(409);
    expect(restored.body.error).toContain('eBay cancelled this order');
    expect((await sales(a.id))[0].status).toBe('Dismissed');
  });

  it('a confirmed sale eBay cancelled can’t be restored once its sell order is closed', async () => {
    const { token } = await loginAs(ALEX);
    const a = await listedListing(token, 5);
    orders = [order(a.id)];
    await syncEbayOrders(env);
    const [sale] = await sales(a.id);
    const confirmed = await confirmSale(token, sale.id);
    expect(confirmed.status).toBe(200);

    orders = [order(a.id, { cancelStatus: { cancelState: 'CANCELED' } })];
    expect((await syncEbayOrders(env)).flags).toEqual([expect.objectContaining({ saleId: sale.id })]);
    expect((await sales(a.id))[0].status).toBe('Confirmed');
    expect((await closeSellOrder(token, confirmed.body.sellOrderId)).status).toBe(200);
    expect((await sales(a.id))[0].status).toBe('Dismissed');

    const restored = await api<{ error: string }>('POST', `/api/ebay/sales/${sale.id}/restore`, { token });
    expect(restored.status).toBe(409);
    expect(restored.body.error).toContain('eBay cancelled this order');
    expect((await sales(a.id))[0].status).toBe('Dismissed');
    const queue = await api<{ sales: { id: string; ebayCancelledAt: string | null }[] }>(
      'GET', '/api/ebay/sales?status=Dismissed', { token });
    expect(queue.body.sales.find(x => x.id === sale.id)!.ebayCancelledAt).not.toBeNull();
  });

  it('a sale dismissed by hand that eBay then cancels can’t be restored', async () => {
    const { token } = await loginAs(ALEX);
    const a = await listedListing(token, 5);
    orders = [order(a.id)];
    await syncEbayOrders(env);
    const [sale] = await sales(a.id);
    expect((await api('POST', `/api/ebay/sales/${sale.id}/dismiss`, { token, body: {} })).status).toBe(200);

    orders = [order(a.id, { cancelStatus: { cancelState: 'CANCELED' } })];
    expect(await syncEbayOrders(env)).toMatchObject({ dismissed: 0, flags: [] });
    const restored = await api<{ error: string }>('POST', `/api/ebay/sales/${sale.id}/restore`, { token });
    expect(restored.status).toBe(409);
    expect(restored.body.error).toContain('eBay cancelled this order');
  });

  it('an order # eBay cancelled can’t be marked sold or restored on a second copy', async () => {
    const { token } = await loginAs(ALEX);
    const a = await listedListing(token, 5);
    orders = [order(a.id)];
    await syncEbayOrders(env);
    const [sale] = await sales(a.id);
    expect((await api('POST', `/api/ebay/sales/${sale.id}/dismiss`, { token, body: {} })).status).toBe(200);
    // Dismissed by hand, so a hand record of the same order # is let through.
    const hand = await markSold(token, a.id, 1, '12-34567-89012');
    expect(hand.status).toBe(201);
    expect((await closeSellOrder(token, hand.body.sellOrderId)).status).toBe(200);

    orders = [order(a.id, { cancelStatus: { cancelState: 'CANCELED' } })];
    await syncEbayOrders(env);
    const again = await markSold(token, a.id, 1, '12-34567-89012');
    expect(again.status).toBe(409);
    expect(again.body.error).toContain('eBay cancelled order');
    const restored = await api<{ error: string }>('POST', `/api/ebay/sales/${hand.body.saleId}/restore`, { token });
    expect(restored.status).toBe(409);
    expect(restored.body.error).toContain('eBay cancelled this order');
  });

  it('a hand-recorded sale whose order the sync first sees cancelled is linked and flagged', async () => {
    const { token } = await loginAs(ALEX);
    const a = await listedListing(token, 5);
    const hand = await markSold(token, a.id, 2, '12-34567-89012');
    expect(hand.status).toBe(201);

    orders = [order(a.id, { cancelStatus: { cancelState: 'CANCELED' } })];
    const r = await syncEbayOrders(env);
    expect(r).toMatchObject({ newSales: 0, linkedManual: 1 });
    expect(r.flags).toEqual([expect.objectContaining({
      saleId: hand.body.saleId, sellOrderId: hand.body.sellOrderId, reason: 'cancelled_after_confirm',
    })]);
    const [row] = await getTestDb()<{ status: string; ebay_line_item_id: string | null; ebay_cancelled_at: Date | null }[]>`
      SELECT status, ebay_line_item_id, ebay_cancelled_at FROM ebay_sales WHERE id = ${hand.body.saleId}`;
    expect(row).toMatchObject({ status: 'Confirmed', ebay_line_item_id: '10055' });
    expect(row.ebay_cancelled_at).not.toBeNull();

    // Its sell order closed, it stays a cancelled order.
    expect((await closeSellOrder(token, hand.body.sellOrderId)).status).toBe(200);
    expect((await api('POST', `/api/ebay/sales/${hand.body.saleId}/restore`, { token })).status).toBe(409);
  });

  /** A sale recorded by hand before order numbers were required: Confirmed, with a sell order and no order #. */
  async function legacyHandSale(token: string, listingId: string, qty: number) {
    const r = await markSold(token, listingId, qty, '12-99999-99999');
    expect(r.status).toBe(201);
    await getTestDb()`UPDATE ebay_sales SET ebay_order_id = NULL, sold_at = '2026-11-21T08:00:00Z' WHERE id = ${r.body.saleId}`;
    return r.body;
  }

  it('a detected sale that matches a hand record without an order # carries the duplicate hint and asks before confirming', async () => {
    const { token } = await loginAs(ALEX);
    const a = await handLinked(token, 5);
    const manual = await legacyHandSale(token, a.id, 2);
    orders = [order(a.id)];
    expect(await syncEbayOrders(env)).toMatchObject({ newSales: 1, linkedManual: 0 });
    const detected = (await sales(a.id)).find(x => x.status === 'Detected')!;

    const queue = await api<{ sales: { id: string; possibleDuplicateOf: unknown }[] }>('GET', '/api/ebay/sales', { token });
    expect(queue.body.sales).toEqual([expect.objectContaining({
      id: detected.id, possibleDuplicateOf: { saleId: manual.saleId, sellOrderId: manual.sellOrderId },
    })]);

    const asked = await confirmSale(token, detected.id);
    expect(asked.status).toBe(409);
    expect(asked.body.possibleDuplicateOf).toEqual({ saleId: manual.saleId, sellOrderId: manual.sellOrderId });
    expect(asked.body.error).toContain(manual.sellOrderId);
    expect(await pickerQty(token, a.lineId)).toBe(a.lotQty - 5);

    // It really was another buyer.
    const another = await confirmSale(token, detected.id, { notDuplicate: true });
    expect(another.status).toBe(200);
    expect(another.body.remaining).toBe(1);
    expect(await pickerQty(token, a.lineId)).toBe(a.lotQty - 5);
  });

  it('a hand record with a mistyped order # still catches the detected sale, and "same sale" takes eBay’s number', async () => {
    const { token } = await loginAs(ALEX);
    const a = await handLinked(token, 5);
    const typed = await markSold(token, a.id, 2, '12-34567-89021');
    expect(typed.status).toBe(201);
    await getTestDb()`UPDATE ebay_sales SET sold_at = '2026-11-21T08:00:00Z' WHERE id = ${typed.body.saleId}`;
    orders = [order(a.id)];
    expect(await syncEbayOrders(env)).toMatchObject({ newSales: 1, linkedManual: 0 });
    const detected = (await sales(a.id)).find(x => x.status === 'Detected')!;

    const asked = await confirmSale(token, detected.id);
    expect(asked.status).toBe(409);
    expect(asked.body.possibleDuplicateOf).toEqual({ saleId: typed.body.saleId, sellOrderId: typed.body.sellOrderId });
    expect(await pickerQty(token, a.lineId)).toBe(a.lotQty - 5);

    const merged = await api('POST', `/api/ebay/sales/${detected.id}/dismiss`, { token, body: { sameAs: typed.body.saleId } });
    expect(merged.status).toBe(200);
    const [row] = await getTestDb()<{ ebay_order_id: string; ebay_line_item_id: string }[]>`
      SELECT ebay_order_id, ebay_line_item_id FROM ebay_sales WHERE id = ${typed.body.saleId}`;
    expect(row).toEqual({ ebay_order_id: '12-34567-89012', ebay_line_item_id: '10055' });
    expect((await events(a.id, 'sale_dismissed'))[0].detail).toMatchObject({
      mergedInto: typed.body.saleId, ebayOrderId: '12-34567-89012', replacedOrderId: '12-34567-89021',
    });
    expect(await pickerQty(token, a.lineId)).toBe(a.lotQty - 5);
  });

  it('"same sale" hands eBay’s order and line item to the hand record', async () => {
    const { token } = await loginAs(ALEX);
    const a = await handLinked(token, 5);
    const manual = await legacyHandSale(token, a.id, 2);
    const other = await legacyHandSale(token, a.id, 1);
    orders = [order(a.id)];
    await syncEbayOrders(env);
    const detected = (await sales(a.id)).find(x => x.status === 'Detected')!;
    const same = (sameAs: unknown) => api<{ error: string }>('POST', `/api/ebay/sales/${detected.id}/dismiss`, { token, body: { sameAs } });

    expect((await same('nope')).status).toBe(400);
    const wrongQty = await same(other.saleId);
    expect(wrongQty.status).toBe(409);
    expect(wrongQty.body.error).toContain('quantities differ');

    expect((await same(manual.saleId)).status).toBe(200);
    const rows = await getTestDb()<{ id: string; status: string; ebay_order_id: string | null; ebay_line_item_id: string | null; fees: string | null }[]>`
      SELECT id, status, ebay_order_id, ebay_line_item_id, fees FROM ebay_sales WHERE listing_id = ${a.id} ORDER BY created_at`;
    expect(rows.map(x => x.id)).toEqual([manual.saleId, other.saleId]);
    expect(rows[0]).toMatchObject({ status: 'Confirmed', ebay_order_id: '12-34567-89012', ebay_line_item_id: '10055' });
    expect(Number(rows[0].fees)).toBe(5.2);
    expect((await events(a.id, 'sale_dismissed'))[0].detail).toMatchObject({ saleId: detected.id, mergedInto: manual.saleId });
    // One sale, one sell order: 3 on orders, 2 left on the listing.
    expect(await pickerQty(token, a.lineId)).toBe(a.lotQty - 5);
    expect(await remainder(a.id)).toBe(2);

    // The sync now knows the hand record as that order.
    expect(await syncEbayOrders(env)).toMatchObject({ newSales: 0, linkedManual: 0 });
    orders = [order(a.id, { cancelStatus: { cancelState: 'CANCELED' } })];
    const cancelled = await syncEbayOrders(env);
    expect(cancelled.flags).toEqual([expect.objectContaining({
      saleId: manual.saleId, sellOrderId: manual.sellOrderId, reason: 'cancelled_after_confirm',
    })]);

    // The merged copy is gone, and so is any way to act on it.
    expect((await api('POST', `/api/ebay/sales/${detected.id}/dismiss`, { token, body: {} })).status).toBe(404);
    expect((await confirmSale(token, detected.id)).status).toBe(404);
    expect((await api('POST', '/api/ebay/sales/7b0e5f0e-3d0c-4f4e-9a55-2d1f7a3c9b10/dismiss', { token, body: {} })).status).toBe(404);
  });

  // ── Bad order lines and failing runs ───────────────────────────────────────

  it('an order with an unreadable date is still recorded', async () => {
    const { token } = await loginAs(ALEX);
    const a = await listedListing(token);
    orders = [order(a.id, { creationDate: 'not-a-date' })];
    expect(await syncEbayOrders(env)).toMatchObject({ newSales: 1, skipped_lines: [] });
    const [{ sold_at }] = await getTestDb()<{ sold_at: Date }[]>`SELECT sold_at FROM ebay_sales WHERE listing_id = ${a.id}`;
    expect(sold_at.toISOString()).toBe('2026-11-20T10:05:00.000Z');
  });

  it('one line that can’t be recorded is skipped, reported and retried; the others stand', async () => {
    const { token } = await loginAs(ALEX);
    const a = await listedListing(token, 3);
    const b = await listedListing(token, 3, 8);
    const second = (quantity: number) => order(b.id, {
      orderId: '12-00000-00002',
      lineItems: [{ ...order(b.id).lineItems[0], lineItemId: '20077', legacyItemId: '110555000998', quantity }],
    });
    const good = a.id < b.id ? [order(a.id), second(0)] : [second(0), order(a.id)];
    orders = good;
    const now = new Date();
    const r = await syncEbayOrders(env, { now: () => now });
    expect(r).toMatchObject({ matched: 2, newSales: 1 });
    expect(r.skipped_lines).toEqual([expect.objectContaining({ ebayOrderId: '12-00000-00002', ebayLineItemId: '20077', listingId: b.id })]);
    expect(r.skipped_lines[0].error).toBeTruthy();
    expect((await sales(a.id)).map(x => x.status)).toEqual(['Detected']);
    expect(await sales(b.id)).toHaveLength(0);
    const conn = async () => (await getTestDb()<{ sync_cursor: Date; last_error: string | null; last_result: { skipped_lines: unknown[] } }[]>`
      SELECT sync_cursor, last_error, last_result FROM ebay_connection`)[0];
    const held = await conn();
    expect(held.last_error).toBeNull();
    expect(held.last_result.skipped_lines).toHaveLength(1);
    // Held back, so the order is read again: a week at most.
    expect(held.sync_cursor.getTime()).toBe(now.getTime() - 7 * 86_400_000);

    orders = [order(a.id), second(1)];
    const retry = await syncEbayOrders(env);
    expect(retry).toMatchObject({ newSales: 1, skipped_lines: [] });
    expect((await sales(b.id)).map(x => x.status)).toEqual(['Detected']);
    expect((await conn()).sync_cursor.getTime()).toBeGreaterThan(now.getTime() - 60_000);
  });

  it('an hour of failed runs notifies managers once', async () => {
    const db = getTestDb();
    const count = async () => (await db<{ n: number }[]>`
      SELECT COUNT(*)::int AS n FROM notifications WHERE kind = 'ebay_sync_failing'`)[0].n;
    const [{ managers }] = await db<{ managers: number }[]>`
      SELECT COUNT(*)::int AS managers FROM users WHERE role = 'manager' AND COALESCE(active, true)`;
    expect(managers).toBeGreaterThan(0);
    const state = { failedRuns: 0 };
    for (let i = 0; i < 5; i++) await noteSyncFailure(env, 'eBay: Internal error', state);
    expect(await count()).toBe(0);
    await noteSyncFailure(env, 'eBay: Internal error', state);
    expect(await count()).toBe(managers);
    await noteSyncFailure(env, 'eBay: Internal error', state);
    expect(await count()).toBe(managers);
  });

  // ── A publish that reached eBay unrecorded ─────────────────────────────────

  it('an order for a listing still to post marks it Live and raises the sale', async () => {
    const { token } = await loginAs(ALEX);
    const a = await queuedListing(token, 2);
    await getTestDb()`UPDATE ebay_listings SET ebay_offer_id = 'off-1' WHERE id = ${a.id}`;
    onEbay((c) => (c.method === 'GET' && c.path === '/sell/inventory/v1/offer'
      ? json({ offers: [{ offerId: 'off-1', status: 'PUBLISHED', listing: { listingId: '110555000321', listingStatus: 'ACTIVE' } }] })
      : undefined));
    orders = [order(a.id)];
    const r = await syncEbayOrders(env);
    expect(r).toMatchObject({ recoveredListings: 1, newSales: 1, skipped_lines: [] });
    expect(await listing(a.id)).toMatchObject({
      status: 'Listed', ebay_offer_id: 'off-1', ebay_item_id: '110555000321', ebay_url: 'https://sandbox.ebay.com/itm/110555000321',
    });
    const [ev] = await events(a.id, 'listed');
    expect(ev.detail).toMatchObject({ recovered: true, via: 'sync', offerId: 'off-1' });
    expect(ev.actor_id).toBeNull();
    const [sale] = await sales(a.id);
    const confirmed = await confirmSale(token, sale.id);
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.listingStatus).toBe('Sold');
    expect(await pickerQty(token, a.lineId)).toBe(a.lotQty - 2);

    // A listing stranded before offer ids were kept: the order's own item # is used.
    const b = await queuedListing(token, 2);
    onEbay((c) => (c.method === 'GET' && c.path === '/sell/inventory/v1/offer' ? ebayError(404, 25713, 'This Offer is not available.') : undefined));
    orders = [order(b.id, { orderId: '12-00000-00003', lineItems: [{ ...order(b.id).lineItems[0], lineItemId: '30011', legacyItemId: '110555000777' }] })];
    expect(await syncEbayOrders(env)).toMatchObject({ recoveredListings: 1, newSales: 1 });
    expect(await listing(b.id)).toMatchObject({ status: 'Listed', ebay_offer_id: null, ebay_item_id: '110555000777' });
  });

  it('a recovered listing whose item # another listing holds is skipped and reported, not marked', async () => {
    const { token } = await loginAs(ALEX);
    const taken = await listedListing(token);
    const b = await queuedListing(token, 2);
    onEbay((c) => (c.method === 'GET' && c.path === '/sell/inventory/v1/offer' ? ebayError(404, 25713, 'This Offer is not available.') : undefined));
    // The order names this listing's SKU but the other listing's item #.
    orders = [order(b.id)];
    const r = await syncEbayOrders(env);
    expect(r).toMatchObject({ recoveredListings: 0, newSales: 0 });
    expect(r.skipped_lines).toHaveLength(1);
    expect((await listing(b.id)).status).toBe('Queued');
    expect((await listing(taken.id)).status).toBe('Listed');
  });

  it('a request eBay refuses while recovering a listing skips that line, not the run', async () => {
    const { token } = await loginAs(ALEX);
    const b = await queuedListing(token, 2);
    await getTestDb()`UPDATE ebay_listings SET ebay_offer_id = 'off-1' WHERE id = ${b.id}`;
    onEbay((c) => (c.method === 'GET' && c.path === '/sell/inventory/v1/offer' ? ebayError(400, 25001, 'A system error has occurred.') : undefined));
    orders = [order(b.id)];
    const r = await syncEbayOrders(env);
    expect(r).toMatchObject({ recoveredListings: 0, newSales: 0 });
    expect(r.skipped_lines).toHaveLength(1);
    expect(r.skipped_lines[0].error).toContain('A system error has occurred.');
    expect((await listing(b.id)).status).toBe('Queued');
    const [conn] = await getTestDb()<{ last_error: string | null }[]>`SELECT last_error FROM ebay_connection`;
    expect(conn.last_error).toBeNull();
  });

  // ── A sold-out listing whose sale is undone ────────────────────────────────

  /** A published one-unit listing, sold out by hand and then put back by closing its sell order. */
  async function soldOutThenUndone(token: string) {
    const a = await listedListing(token, 1, 9, 2);
    const sold = await markSold(token, a.id, 1, '12-55555-55555');
    expect(sold.body.listingStatus).toBe('Sold');
    expect((await closeSellOrder(token, sold.body.sellOrderId)).status).toBe(200);
    // Listed again and still holding the unit: eBay hasn't been asked yet.
    expect(await listing(a.id)).toMatchObject({ status: 'Listed', ebay_recheck: true });
    expect(await pickerQty(token, a.lineId)).toBe(a.lotQty - 1);
    return a;
  }
  function offer9(listingStatus: string) {
    onEbay((c) => {
      if (c.method === 'GET' && c.path === '/sell/inventory/v1/offer') {
        return json({ offers: [{ offerId: 'off-9', status: 'PUBLISHED', listing: { listingId: '110555000999', listingStatus } }] });
      }
      if (c.method === 'POST' && c.path === '/sell/inventory/v1/offer/off-9/withdraw') return ebayError(400, 25002, 'The listing cannot be ended.');
      return undefined;
    });
  }

  it('a sold-out published listing whose sale is undone stays held until eBay is asked, then ends', async () => {
    const { token } = await loginAs(ALEX);
    const a = await soldOutThenUndone(token);
    offer9('OUT_OF_STOCK');
    expect(await syncEbayOrders(env)).toMatchObject({ endedReleased: 1 });
    expect(await listing(a.id)).toMatchObject({ status: 'Ended', end_reason: 'other', ebay_recheck: false });
    expect(await pickerQty(token, a.lineId)).toBe(a.lotQty);
    expect((await events(a.id, 'ended'))[0]).toMatchObject({ actor_id: null, detail: { via: 'sync', ebayListingStatus: 'OUT_OF_STOCK', returnedQty: 1 } });
    const [inv] = await getTestDb()<{ actor_id: string | null; detail: Record<string, unknown> }[]>`
      SELECT actor_id, detail FROM inventory_events WHERE order_line_id = ${a.lineId} AND kind = 'ebay_ended'`;
    expect(inv).toMatchObject({ actor_id: null, detail: { listing: a.id, returnedQty: 1 } });
  });

  it('…and ends without a withdraw when eBay ended the item itself', async () => {
    const { token } = await loginAs(ALEX);
    const a = await soldOutThenUndone(token);
    offer9('EBAY_ENDED');
    expect(await syncEbayOrders(env)).toMatchObject({ endedReleased: 1 });
    expect(await listing(a.id)).toMatchObject({ status: 'Ended', ebay_recheck: false });
    expect(called('POST', /\/withdraw$/)).toHaveLength(0);
    expect(await pickerQty(token, a.lineId)).toBe(a.lotQty);
  });

  it('…and stays live when eBay still sells it', async () => {
    const { token } = await loginAs(ALEX);
    const a = await soldOutThenUndone(token);
    offer9('ACTIVE');
    expect(await syncEbayOrders(env)).toMatchObject({ endedReleased: 0 });
    expect(await listing(a.id)).toMatchObject({ status: 'Listed', ebay_recheck: false });
    expect(called('POST', /\/withdraw$/)).toHaveLength(0);
    expect(await pickerQty(token, a.lineId)).toBe(a.lotQty - 1);
  });

  it('…and waits while a sale is waiting on it', async () => {
    const { token } = await loginAs(ALEX);
    const a = await soldOutThenUndone(token);
    offer9('OUT_OF_STOCK');
    orders = [one(a.id, 1)];
    expect(await syncEbayOrders(env)).toMatchObject({ newSales: 1, endedReleased: 0 });
    expect(await listing(a.id)).toMatchObject({ status: 'Listed', ebay_recheck: true });
    expect(await pickerQty(token, a.lineId)).toBe(a.lotQty - 1);
  });

  it('…and an eBay failure while asking keeps the unit held and the orders recorded', async () => {
    const { token } = await loginAs(ALEX);
    const a = await soldOutThenUndone(token);
    const b = await listedListing(token, 3, 8);
    onEbay((c) => (c.method === 'GET' && c.path === '/sell/inventory/v1/offer' ? ebayError(500, 25001, 'A system error has occurred.') : undefined));
    orders = [order(b.id, { lineItems: [{ ...order(b.id).lineItems[0], legacyItemId: '110555000998' }] })];
    expect(await syncEbayOrders(env)).toMatchObject({ newSales: 1, endedReleased: 0 });
    expect(await listing(a.id)).toMatchObject({ status: 'Listed', ebay_recheck: true });
    expect(await pickerQty(token, a.lineId)).toBe(a.lotQty - 1);
  });
});
