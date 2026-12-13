import { describe, it, expect, beforeAll } from 'vitest';
import { resetDb, getTestDb } from './helpers/db';
import { createOAuthClient } from '../src/oauth/clients';
import { signAccessToken, generateSigningKey } from '../src/oauth/tokens';
import { LEADS_TOOLS } from '../src/mcp/tools/bridgedLeads';
import { api } from './helpers/app';
import { loginAs, ALEX, MARCUS } from './helpers/auth';
import type { Env } from '../src/types';

async function call(bearer: string, name: string, args: Record<string, unknown> = {}, env?: Partial<Env>) {
  const r = await api('POST', '/api/mcp', {
    headers: { authorization: `Bearer ${bearer}` },
    body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    ...(env ? { env } : {}),
  });
  const body = r.body as any;
  const text: string = body.result?.content?.[0]?.text ?? body.error?.message ?? '';
  const isError = body.result?.isError === true || body.error !== undefined;
  return { isError, text, json: isError ? null : JSON.parse(text) };
}

describe('MCP leads:read tools', () => {
  let manager: string;
  let purchaser: string;
  let noLeads: string;
  let threadId: number;

  beforeAll(async () => {
    await resetDb();
    const key = await generateSigningKey();
    process.env.__TEST_OAUTH_KEY__ = key;
    process.env.OAUTH_ISSUER_URL = 'http://localhost:8787';
    const sql = getTestDb();
    const env = {
      OAUTH_ISSUER_URL: 'http://localhost:8787', OAUTH_SIGNING_KEY_CURRENT: key, OAUTH_ACCESS_TOKEN_TTL_SEC: '900',
    } as any;
    const alex = await loginAs(ALEX);
    const marcus = await loginAs(MARCUS);
    const client = await createOAuthClient(sql, {
      name: 'leads', redirectUris: [], grantTypes: ['client_credentials'],
      scopes: ['leads:read', 'finance:read'], createdBy: alex.user.id, public: false,
    });
    manager = await signAccessToken(env, { clientId: client.clientId, userId: alex.user.id, scopes: ['leads:read'] });
    purchaser = await signAccessToken(env, { clientId: client.clientId, userId: marcus.user.id, scopes: ['leads:read'] });
    noLeads = await signAccessToken(env, { clientId: client.clientId, userId: alex.user.id, scopes: ['finance:read'] });

    // A Reddit seller with a hyphenated name, claimed and replied to, and a
    // buyer who bought from them.
    await sql`
      INSERT INTO reddit_leads (username, display_name, sales, buys, subreddits, items_sold, claimed_by, claimed_name,
                                claimed_at, stage)
      VALUES ('ram-seller_01', 'RAM-Seller_01', 42, 3, '{homelabsales}', '{"64GB DDR4"}', ${alex.user.id}, 'Alex',
              NOW(), 'replied'),
             ('quiet_one', 'quiet_one', 5, 0, '{hardwareswap}', '{}', NULL, NULL, NULL, 'claimed')`;
    await sql`
      INSERT INTO reddit_lead_events (username, actor_id, actor_name, kind, detail)
      VALUES ('ram-seller_01', ${alex.user.id}, 'Alex', 'reply', 'Have 20 sticks, $30 each')`;
    await sql`INSERT INTO reddit_lead_buyers (username, display_name, buys, sales) VALUES ('big-buyer', 'Big-Buyer', 77, 1)`;
    await sql`
      INSERT INTO reddit_lead_trades (buyer, seller, item, traded_on, url, subreddit)
      VALUES ('big-buyer', 'ram-seller_01', '64GB DDR4', '2026-11-30', 'https://www.reddit.com/r/homelabsales/x', 'homelabsales')`;

    // A Facebook chat whose photos are Facebook-signed URLs.
    const [acct] = await sql<{ id: number }[]>`
      INSERT INTO fb_chat_accounts (fb_uid, label, client_id) VALUES ('100000001', 'Office', 'device:abc')
      RETURNING id::int AS id`;
    const [thread] = await sql<{ id: number }[]>`
      INSERT INTO fb_chat_threads (account_id, fb_thread_id, buyer_name, listing_title, last_seq, last_inbound_seq)
      VALUES (${acct.id}, 'Pat · 64GB DDR4', 'Pat', '64GB DDR4 RDIMM', 2, 2) RETURNING id::int AS id`;
    threadId = thread.id;
    await sql`
      INSERT INTO fb_chat_messages (thread_id, seq, direction, source, body, images)
      VALUES (${threadId}, 1, 'out', 'facebook', 'Still available', '[]'),
             (${threadId}, 2, 'in', 'facebook', 'Is this ECC?', ${sql.json(['https://scontent.xx.fbcdn.net/v/t1/p.jpg?oh=SIGNED&oe=1'])})`;

    // An eBay listing with one detected sale.
    await sql`
      INSERT INTO ebay_listings (id, qty, list_price, title, spec, status)
      VALUES ('EB-9001', 4, 35.00, '64GB DDR4 RDIMM', '64GB 2Rx4 DDR4-2933', 'Queued')`;
    await sql`
      INSERT INTO ebay_sales (listing_id, qty, unit_price, buyer, status) VALUES ('EB-9001', 1, 35.00, 'ebuyer', 'Detected')`;
  });

  it('list_reddit_leads returns every lead with the caller\'s attention count', async () => {
    const r = await call(manager, 'list_reddit_leads');
    expect(r.isError).toBe(false);
    const n = (await getTestDb()<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM reddit_leads`)[0].n;
    expect(r.json.count).toBe(n);
    expect(r.json.leads.map((l: any) => l.username)).toContain('ram-seller_01');
    expect(r.json.attention).toBe(0); // replied with no follow-up due
    expect(typeof r.json.firstDmCap).toBe('number');
  });

  it('get_reddit_lead takes names Reddit allows, any case, with or without u/', async () => {
    for (const username of ['ram-seller_01', 'u/RAM-Seller_01', '/u/ram-seller_01']) {
      const r = await call(manager, 'get_reddit_lead', { username });
      expect({ username, err: r.isError ? r.text : null }).toEqual({ username, err: null });
      expect(r.json.lead.stage).toBe('replied');
      expect(r.json.history[0].detail).toBe('Have 20 sticks, $30 each');
      expect(r.json.buyers).toEqual([{ username: 'big-buyer', name: 'Big-Buyer' }]);
    }
  });

  it('list_reddit_buyers and get_reddit_buyer answer', async () => {
    const list = await call(manager, 'list_reddit_buyers');
    expect(list.isError).toBe(false);
    expect(list.json.count).toBe(1);
    const one = await call(manager, 'get_reddit_buyer', { username: 'Big-Buyer' });
    expect(one.isError).toBe(false);
    expect(one.json.buyer.sellers).toBe(1);
    expect(one.json.sellers[0].trades[0].item).toBe('64GB DDR4');
  });

  it('rejects a username that is not a Reddit name, before any route runs', async () => {
    for (const username of ['../tracker/llm-keys', 'a', 'has space', 'x'.repeat(31), 'dot.ted']) {
      const r = await call(manager, 'get_reddit_lead', { username });
      expect({ username, isError: r.isError }).toEqual({ username, isError: true });
      expect(r.text).toMatch(/must be a Reddit username/);
    }
    const missing = await call(manager, 'get_reddit_buyer', { username: 'nobody_here' });
    expect(missing.isError).toBe(true);
    expect(missing.text).toMatch(/404/);
  });

  it('tracker tools fail fast and clearly when the tracker is not configured', async () => {
    const t0 = Date.now();
    const matches = await call(manager, 'list_tracker_matches', { limit: 10 });
    const stats = await call(manager, 'get_tracker_stats', { window: '7d' });
    expect(Date.now() - t0).toBeLessThan(5_000);
    for (const r of [matches, stats]) {
      expect(r.isError).toBe(true);
      expect(r.text).toMatch(/Tracker is not configured.*501/);
    }
    expect(LEADS_TOOLS.filter(t => t.external).map(t => t.def.name).sort())
      .toEqual(['get_tracker_stats', 'list_tracker_matches']);
  });

  it('tracker tools fail fast and clearly when the tracker is unreachable', async () => {
    // Port 1 on loopback: refused at once, no real tracker is called. The
    // signing key is named again: spreading the test env drops its getters.
    const env = {
      TRACKER_API_URL: 'http://127.0.0.1:1', TRACKER_API_TOKEN: 'test',
      OAUTH_SIGNING_KEY_CURRENT: process.env.__TEST_OAUTH_KEY__,
    };
    const t0 = Date.now();
    for (const name of ['list_tracker_matches', 'get_tracker_stats']) {
      const r = await call(manager, name, {}, env);
      expect(r.isError).toBe(true);
      expect(r.text).toMatch(/Tracker API is unreachable.*502/);
    }
    expect(Date.now() - t0).toBeLessThan(5_000);
  });

  it('fb-chat tools answer and never return photo URLs', async () => {
    const summary = await call(manager, 'get_fb_chat_summary');
    expect(summary.isError).toBe(false);
    expect(summary.json.unread).toBe(1);

    const accounts = await call(manager, 'list_fb_chat_accounts');
    expect(accounts.isError).toBe(false);
    expect(accounts.json.accounts[0].label).toBe('Office');

    const threads = await call(manager, 'list_fb_chat_threads', { filter: 'unread', q: 'ECC' });
    expect(threads.isError).toBe(false);
    expect(threads.json.threads.map((t: any) => t.id)).toEqual([threadId]);

    const thread = await call(manager, 'get_fb_chat_thread', { id: String(threadId) });
    expect(thread.isError).toBe(false);
    expect(thread.json.messages.map((m: any) => m.body)).toEqual(['Still available', 'Is this ECC?']);
    expect(thread.json.messages[1].photos).toBe(1);
    expect(thread.text).not.toMatch(/fbcdn|SIGNED/);
    for (const m of thread.json.messages) {
      expect(m).not.toHaveProperty('images');
      expect(m).not.toHaveProperty('media');
    }
  });

  it('fb-chat rejects a bad thread id or filter', async () => {
    const bad = await call(manager, 'get_fb_chat_thread', { id: '../telegram' });
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/must be an id/);
    const missing = await call(manager, 'get_fb_chat_thread', { id: '999999' });
    expect(missing.isError).toBe(true);
    expect(missing.text).toMatch(/404/);
    const filter = await call(manager, 'list_fb_chat_threads', { filter: 'secret' });
    expect(filter.isError).toBe(true);
    expect(filter.text).toMatch(/400/);
  });

  it('eBay tools answer, and the listing list is complete', async () => {
    const list = await call(manager, 'list_ebay_listings', {});
    expect(list.isError).toBe(false);
    expect(list.json.complete).toBe(true);
    const n = (await getTestDb()<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM ebay_listings`)[0].n;
    expect(list.json.count).toBe(n);
    expect(list.json.rows.map((l: any) => l.id)).toContain('EB-9001');

    const one = await call(manager, 'get_ebay_listing', { id: 'EB-9001' });
    expect(one.isError).toBe(false);
    expect(one.json.listing.sales).toHaveLength(1);

    const sales = await call(manager, 'list_ebay_sales', {});
    expect(sales.isError).toBe(false);
    expect(sales.json.sales.map((s: any) => s.listingId)).toContain('EB-9001');

    const bad = await call(manager, 'get_ebay_listing', { id: 'EB 1/../x' });
    expect(bad.isError).toBe(true);
    const missing = await call(manager, 'get_ebay_listing', { id: 'EB-0' });
    expect(missing.isError).toBe(true);
    expect(missing.text).toMatch(/404/);
  });

  it('keeps the routes\' own role checks: a purchaser is refused manager-only pages', async () => {
    for (const name of ['get_fb_chat_summary', 'list_fb_chat_threads', 'list_ebay_listings', 'list_tracker_matches']) {
      const r = await call(purchaser, name);
      expect({ name, isError: r.isError }).toEqual({ name, isError: true });
      expect(r.text).toMatch(/403/);
    }
    // Reddit leads are a purchaser's page too, in the purchaser's shape.
    const leads = await call(purchaser, 'get_reddit_lead', { username: 'ram-seller_01' });
    expect(leads.isError).toBe(false);
    expect(leads.json.lead.holderName).toBeNull();
    expect(leads.json.history).toEqual([]);
  });

  it('list_reddit_leads answers past the size cap a slice at a time', async () => {
    const sql = getTestDb();
    // About 500 KB of leads: past the 300 000 characters one answer carries.
    await sql`
      INSERT INTO reddit_leads (username, display_name, sales, buys, subreddits, items_sold, stage)
      SELECT 'bulk_' || g, 'bulk_' || g, 1, 0, '{homelabsales}', ARRAY[repeat('x', 1000)], 'claimed'
        FROM generate_series(1, 500) g`;
    const total = (await sql<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM reddit_leads`)[0].n;
    const seen: string[] = [];
    let offset: number | undefined;
    for (let i = 0; i < 10; i++) {
      const r = await call(manager, 'list_reddit_leads', offset === undefined ? {} : { offset });
      expect(r.isError).toBe(false);
      expect(r.text.length).toBeLessThan(320_000);
      expect(r.json.total).toBe(total);
      seen.push(...r.json.leads.map((l: any) => l.username));
      if (r.json.complete) break;
      expect(r.json.nextOffset).toBe(seen.length);
      offset = r.json.nextOffset;
    }
    expect(seen.length).toBe(total);
    expect(new Set(seen).size).toBe(total);
    expect((await call(manager, 'list_reddit_leads', { offset: -1 })).isError).toBe(true);
  });

  it('is invisible without the leads:read scope', async () => {
    const r = await call(noLeads, 'list_reddit_leads');
    expect(r.isError).toBe(true);
  });
});
