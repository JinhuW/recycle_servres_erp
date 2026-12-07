import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDb } from './helpers/db';
import { api, testEnv } from './helpers/app';
import { loginAs, ALEX, MARCUS } from './helpers/auth';
import { getDb } from '../src/db';
import type { Env } from '../src/types';

const TRACKER = { TRACKER_API_URL: 'http://tracker.test', TRACKER_API_TOKEN: 'tracker-token' };
const KEY = 'rapi_live_test_key_wxyz9876';
const PATH = '/api/tracker/secrets/redditapis_key';

type Call = { url: string; method: string; headers: Headers; body: string | null };

/** Fakes redditapis.com's monitor list and the tracker's secret route. */
function stubUpstreams(status: { vendor?: number; tracker?: number } = {}) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    calls.push({
      url, method: init?.method ?? 'GET', headers: new Headers(init?.headers),
      body: typeof init?.body === 'string' ? init.body : null,
    });
    const json = (code: number, body: unknown) =>
      new Response(JSON.stringify(body), { status: code, headers: { 'content-type': 'application/json' } });
    if (url.startsWith('http://tracker.test')) return json(status.tracker ?? 200, { ok: true });
    if (url === 'https://api.redditapis.com/api/reddit/monitor/list') return json(status.vendor ?? 200, { monitors: [] });
    return json(404, {});
  }));
  return calls;
}

describe('the redditapis.com key pasted on Monitors ▸ Reddit', () => {
  let token: string;
  beforeEach(async () => {
    await resetDb();
    ({ token } = await loginAs(ALEX));
  });
  afterEach(() => vi.unstubAllGlobals());

  type Status = { configured: boolean; last4: string | null; trackerSynced: boolean | null; unreadable: boolean; canStore: boolean };
  type Saved = { ok?: boolean; last4?: string; trackerSynced?: boolean; trackerError?: string; error?: string };
  const put = (value: string = KEY, env: Partial<Env> = TRACKER) => api<Saved>('PUT', PATH, { token, env, body: { value } });
  const del = (env: Partial<Env> = TRACKER) => api<Saved>('DELETE', PATH, { token, env });
  const sync = (env: Partial<Env> = TRACKER) => api<Saved>('POST', `${PATH}/sync`, { token, env });
  const status = async () => (await api<Status>('GET', PATH, { token, env: TRACKER })).body;
  const rows = () => getDb(testEnv)<{ value_enc: string; last4: string; tracker_synced: boolean; updated_by: string | null }[]>`
    SELECT value_enc, last4, tracker_synced, updated_by FROM tracker_secrets`;
  const trackerCalls = (calls: Call[]) => calls.filter(c => c.url.startsWith('http://tracker.test'));

  it('tests the key, stores it sealed, pushes it to the tracker, and shows only its last four', async () => {
    expect(await status()).toEqual({ configured: false, last4: null, trackerSynced: null, unreadable: false, canStore: true });

    const calls = stubUpstreams();
    const r = await put(`  ${KEY}\n`);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true, last4: '9876', trackerSynced: true });

    const test = calls.find(c => c.url.includes('redditapis.com'))!;
    expect(test.headers.get('authorization')).toBe(`Bearer ${KEY}`);
    const [push] = trackerCalls(calls);
    expect(push).toMatchObject({ method: 'PUT', url: 'http://tracker.test/api/secrets/redditapis_key' });
    expect(push!.headers.get('authorization')).toBe('Bearer tracker-token');
    expect(JSON.parse(push!.body!)).toEqual({ value: KEY });

    const [row] = await rows();
    expect(row!.value_enc).toMatch(/^v1\./);
    expect(row!.value_enc).not.toContain(KEY);
    expect(row).toMatchObject({ last4: '9876', tracker_synced: true });
    expect(row!.updated_by).not.toBeNull();

    const shown = await api<Status>('GET', PATH, { token, env: TRACKER });
    expect(shown.body).toEqual({ configured: true, last4: '9876', trackerSynced: true, unreadable: false, canStore: true });
    expect(JSON.stringify(shown.body)).not.toContain(KEY);
  });

  it('stores nothing when redditapis.com refuses the key or cannot test it', async () => {
    let calls = stubUpstreams({ vendor: 401 });
    const refused = await put();
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe('redditapis.com refused this key');
    expect(trackerCalls(calls)).toHaveLength(0);

    calls = stubUpstreams({ vendor: 503 });
    const down = await put();
    expect(down.status).toBe(400);
    expect(down.body.error).toMatch(/answered 503/);
    expect(trackerCalls(calls)).toHaveLength(0);
    expect(await rows()).toHaveLength(0);
  });

  it('keeps the key when the tracker is down, and a retry pushes it again', async () => {
    stubUpstreams({ tracker: 503 });
    const r = await put();
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, trackerSynced: false, trackerError: 'Tracker answered 503' });
    expect(await status()).toMatchObject({ configured: true, trackerSynced: false });
    expect((await sync()).body).toMatchObject({ trackerSynced: false });

    const calls = stubUpstreams();
    expect((await sync()).body).toEqual({ ok: true, trackerSynced: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: 'PUT', url: 'http://tracker.test/api/secrets/redditapis_key' });
    expect(JSON.parse(calls[0]!.body!)).toEqual({ value: KEY });
    expect((await status()).trackerSynced).toBe(true);
  });

  it('says so when the tracker predates the key, or none is configured', async () => {
    stubUpstreams({ tracker: 404 });
    const old = await put();
    expect(old.status).toBe(200);
    expect(old.body.trackerSynced).toBe(false);
    expect(old.body.trackerError).toMatch(/too old/);

    const none = await put(KEY, {});
    expect(none.body).toMatchObject({ ok: true, trackerSynced: false, trackerError: 'Tracker is not configured' });
    expect(await rows()).toHaveLength(1);
  });

  it('pushes a removal before deleting, and keeps the key while the tracker has not taken it', async () => {
    stubUpstreams();
    await put();

    let calls = stubUpstreams({ tracker: 503 });
    const refused = await del();
    expect(refused.status).toBe(502);
    expect(refused.body.error).toMatch(/still holds the key/);
    expect(await rows()).toHaveLength(1);

    calls = stubUpstreams();
    expect((await del()).body).toEqual({ ok: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: 'DELETE', url: 'http://tracker.test/api/secrets/redditapis_key' });
    expect(await rows()).toHaveLength(0);
    expect((await sync()).status).toBe(404);
  });

  it("passes on the tracker's 409 while its post source needs the key, and keeps the key", async () => {
    stubUpstreams();
    await put();
    const reason = 'poll_source is "webhook", and the vendor sync needs this key: set poll_source to "reddit" first';
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify({ error: reason, usedBy: ['poll_source'] }),
      { status: 409, headers: { 'content-type': 'application/json' } })));
    const refused = await api<{ error?: string; code?: string }>('DELETE', PATH, { token, env: TRACKER });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('inUse');
    expect(refused.body.error).toContain(reason);
    expect(await rows()).toHaveLength(1);
  });

  it('keeps a key saved while a removal was out, and offers its push again', async () => {
    stubUpstreams();
    await put();
    const NEWER = 'rapi_live_newer_key_abcd1111';
    // The tracker takes the removal after the new save has stored its row.
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.startsWith('http://tracker.test') && init?.method === 'DELETE') {
        stubUpstreams();
        expect((await put(NEWER)).status).toBe(200);
      }
      return new Response(JSON.stringify({ ok: true, monitors: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }));
    expect((await del()).status).toBe(200);

    expect(await status()).toMatchObject({ configured: true, last4: '1111', trackerSynced: false });
    const calls = stubUpstreams();
    expect((await sync()).body).toMatchObject({ ok: true, trackerSynced: true });
    expect(JSON.parse(trackerCalls(calls)[0]!.body!)).toEqual({ value: NEWER });
  });

  it('removes the key here when the tracker has no such route, or there is no tracker', async () => {
    stubUpstreams();
    await put();
    stubUpstreams({ tracker: 404 });
    expect((await del()).status).toBe(200);

    stubUpstreams();
    await put();
    const calls = stubUpstreams();
    expect((await del({})).status).toBe(200);
    expect(calls).toHaveLength(0);
    expect(await rows()).toHaveLength(0);
  });

  it('shows a saved key it cannot unseal, and will not push it', async () => {
    await getDb(testEnv)`
      INSERT INTO tracker_secrets (name, value_enc, last4, tracker_synced) VALUES ('redditapis_key', 'v1.a.b.c', 'abcd', TRUE)`;
    expect(await status()).toMatchObject({ configured: true, last4: 'abcd', unreadable: true });
    const calls = stubUpstreams();
    expect((await sync()).status).toBe(409);
    expect(calls).toHaveLength(0);
  });

  it('refuses a blank, spaced or oversized key, another secret name, and non-managers', async () => {
    const calls = stubUpstreams();
    expect((await put('   ')).status).toBe(400);
    expect((await put('two words')).status).toBe(400);
    expect((await put('k'.repeat(501))).status).toBe(400);
    expect((await api('PUT', '/api/tracker/secrets/other_key', { token, env: TRACKER, body: { value: KEY } })).status).toBe(404);

    const { token: pur } = await loginAs(MARCUS);
    expect((await api('GET', PATH, { token: pur, env: TRACKER })).status).toBe(403);
    expect((await api('PUT', PATH, { token: pur, env: TRACKER, body: { value: KEY } })).status).toBe(403);
    expect((await api('DELETE', PATH, { token: pur, env: TRACKER })).status).toBe(403);
    expect((await api('POST', `${PATH}/sync`, { token: pur, env: TRACKER })).status).toBe(403);
    expect(calls).toHaveLength(0);
    expect(await rows()).toHaveLength(0);
  });

  it('refuses to store a key in production with no sealing key', async () => {
    const calls = stubUpstreams();
    const env = { ...TRACKER, NODE_ENV: 'production', FB_POOL_KEY: '' };
    expect((await api<Saved>('PUT', PATH, { token, env, body: { value: KEY } })).status).toBe(503);
    expect((await api<Status>('GET', PATH, { token, env })).body.canStore).toBe(false);
    expect(calls).toHaveLength(0);
  });
});
