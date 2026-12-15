import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDb } from './helpers/db';
import { api, testEnv } from './helpers/app';
import { loginAs, ALEX, MARCUS } from './helpers/auth';
import { getDb } from '../src/db';
import { aiKeys, invalidateAiKeys } from '../src/ai/keys';
import { _resetForTests } from '../src/ai/catalogue';
import { aiImageJson, invalidateAiModelsSetting, resolveModel } from '../src/ai/llm';
import { describeOcr, featureProvider, NO_KEY_ERROR } from '../src/ai/index';
import type { Env } from '../src/types';
import { seedAiKey } from './helpers/aiKeys';

const TRACKER = { TRACKER_API_URL: 'http://tracker.test', TRACKER_API_TOKEN: 'tracker-token' };
const KEY = 'sk-ant-test-key-abcd1234';
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]).buffer;

type Call = { url: string; method: string; headers: Headers; body: string | null };

const TRACKER_SETTINGS = { llm_model: 'openai/gpt-4o-mini', candidate_eval_prompt: '', candidate_llm_model: '' };

/**
 * Fakes Anthropic's model list and messages, and the tracker's key route and
 * settings. `trackerSettings: null` fails the settings read with `tracker`'s status.
 */
function stubUpstreams({
  anthropic = 200, tracker = 200,
  trackerSettings = TRACKER_SETTINGS as Record<string, unknown> | null,
} = {}) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    calls.push({
      url, method: init?.method ?? 'GET', headers: new Headers(init?.headers),
      body: typeof init?.body === 'string' ? init.body : null,
    });
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (url === 'http://tracker.test/api/settings' && trackerSettings) {
      return json(200, { settings: trackerSettings });
    }
    if (url.startsWith('http://tracker.test')) return json(tracker, tracker === 200 ? { ok: true, last4: '1234' } : {});
    if (url.includes('/v1/models')) {
      if (anthropic !== 200) return json(anthropic, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } });
      return json(200, {
        data: [{ type: 'model', id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5', created_at: '2026-01-01T00:00:00Z', capabilities: null, max_input_tokens: 1000000, lifecycle: 'active' }],
        has_more: false, first_id: 'claude-sonnet-5-5', last_id: 'claude-sonnet-5-5',
      });
    }
    if (url.includes('/v1/messages')) {
      return json(200, {
        id: 'm', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5',
        content: [{ type: 'text', text: '{"ok":true}' }], stop_reason: 'end_turn', stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    }
    return json(404, {});
  }));
  return calls;
}

/** The credential an SDK call carried, whichever header the SDK puts it in. */
const credential = (c: Call) => c.headers.get('x-api-key') ?? c.headers.get('authorization')?.replace(/^Bearer /, '');

describe('AI provider keys pasted on Settings ▸ AI models', () => {
  let token: string;
  beforeEach(async () => {
    await resetDb();
    invalidateAiKeys();
    _resetForTests();
    ({ token } = await loginAs(ALEX));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    invalidateAiKeys();
  });

  const put = (key: string, env: Partial<Env> = TRACKER) =>
    api<{ ok?: boolean; last4?: string; trackerSynced?: boolean; trackerError?: string; error?: string }>(
      'PUT', '/api/ai/keys/anthropic', { token, env, body: { key } });
  const providers = (env: Partial<Env> = {}) =>
    api<{ providers: Array<{ id: string; configured: boolean; source: string | null; last4: string | null; trackerSynced: boolean | null }> }>(
      'GET', '/api/ai/providers', { token, env });

  it('tests the key, stores it sealed, pushes it to the tracker, and shows only its last four', async () => {
    const calls = stubUpstreams();
    const r = await put(KEY);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true, last4: '1234', trackerSynced: true });

    const test = calls.find(c => c.url.includes('/v1/models'))!;
    expect(credential(test)).toBe(KEY);

    const push = calls.find(c => c.url === 'http://tracker.test/api/llm-keys/anthropic')!;
    expect(push.method).toBe('PUT');
    expect(push.headers.get('authorization')).toBe('Bearer tracker-token');
    expect(JSON.parse(push.body!)).toEqual({ key: KEY });

    const [row] = await getDb(testEnv)<{ sealed: string; last4: string; tracker_synced: boolean }[]>`
      SELECT sealed, last4, tracker_synced FROM ai_provider_keys WHERE provider = 'anthropic'`;
    expect(row!.sealed).not.toContain(KEY);
    expect(row!.sealed).toMatch(/^v1\./);
    expect(row!.tracker_synced).toBe(true);

    const p = await providers();
    expect(p.body.providers.find(x => x.id === 'anthropic'))
      .toMatchObject({ configured: true, source: 'ui', last4: '1234', trackerSynced: true });
    expect(JSON.stringify(p.body)).not.toContain(KEY);
  });

  it('refuses a key the provider rejects, and stores nothing', async () => {
    const calls = stubUpstreams({ anthropic: 401 });
    const r = await put(KEY);
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/rejected this key/);
    expect(calls.some(c => c.url.startsWith('http://tracker.test'))).toBe(false);
    expect(await getDb(testEnv)`SELECT 1 FROM ai_provider_keys`).toHaveLength(0);
  });

  it('keeps the key when the tracker is down, and says so', async () => {
    stubUpstreams({ tracker: 503 });
    const r = await put(KEY);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ trackerSynced: false, trackerError: 'Tracker answered 503' });
    expect((await providers()).body.providers.find(x => x.id === 'anthropic')!.trackerSynced).toBe(false);
  });

  it('is the only key model calls use; an env key behind it is ignored', async () => {
    const calls = stubUpstreams();
    await put(KEY);
    const env = { ...testEnv, ANTHROPIC_API_KEY: 'env-key', AI_MODEL: 'anthropic:claude-sonnet-5-5' } as Env;

    await aiImageJson(env, 'p', png);
    expect(credential(calls.filter(c => c.url.includes('/v1/messages')).at(-1)!)).toBe(KEY);

    const del = await api<{ ok: boolean; trackerSynced: boolean }>(
      'DELETE', '/api/ai/keys/anthropic', { token, env: TRACKER });
    expect(del.body).toEqual({ ok: true, trackerSynced: true });
    expect(calls.some(c => c.method === 'DELETE' && c.url === 'http://tracker.test/api/llm-keys/anthropic')).toBe(true);

    await expect(aiImageJson(env, 'p', png, { model: 'anthropic:claude-sonnet-5-5' })).rejects.toThrow(/No Anthropic/);
    const p = await providers({ ANTHROPIC_API_KEY: 'env-key' });
    expect(p.body.providers.find(x => x.id === 'anthropic')).toEqual({
      id: 'anthropic', label: 'Anthropic (Claude)', configured: false, source: null, last4: null,
      trackerSynced: null, unreadable: false,
    });
    expect(p.body).toMatchObject({ fallbackModel: 'openai/gpt-6-luna', canStore: true });
    expect(p.body).not.toHaveProperty('envModel');
  });

  // Straight after a restart nothing has read the table yet; /api/health
  // used to report no AI at all until some scan did.
  it('/api/health sees a saved key while the cache is still cold', async () => {
    stubUpstreams();
    await put(KEY);
    invalidateAiKeys();
    expect(await describeOcr(testEnv)).toBe('anthropic');
  });

  it('rejects a blank key, an unknown provider, and non-managers', async () => {
    stubUpstreams();
    expect((await put('   ')).status).toBe(400);
    expect((await api('PUT', '/api/ai/keys/gemini', { token, body: { key: KEY } })).status).toBe(400);
    const { token: pur } = await loginAs(MARCUS);
    expect((await api('PUT', '/api/ai/keys/anthropic', { token: pur, body: { key: KEY } })).status).toBe(403);
    expect((await api('DELETE', '/api/ai/keys/anthropic', { token: pur })).status).toBe(403);
  });
});

describe('AI keys and the tracker: order of writes, retries, removals', () => {
  let token: string;
  beforeEach(async () => {
    await resetDb();
    invalidateAiKeys();
    _resetForTests();
    ({ token } = await loginAs(ALEX));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    invalidateAiKeys();
  });

  type Sync = { ok?: boolean; trackerSynced?: boolean; trackerError?: string; error?: string; usedBy?: string[]; code?: string };
  const put = (env: Partial<Env> = TRACKER) => api<Sync>('PUT', '/api/ai/keys/anthropic', { token, env, body: { key: KEY } });
  const del = (env: Partial<Env> = TRACKER) => api<Sync>('DELETE', '/api/ai/keys/anthropic', { token, env });
  const sync = (env: Partial<Env> = TRACKER) => api<Sync>('POST', '/api/ai/keys/anthropic/sync', { token, env });
  const status = async () => (await api<{ providers: Array<{ id: string; configured: boolean; source: string | null; trackerSynced: boolean | null; unreadable: boolean }> }>(
    'GET', '/api/ai/providers', { token })).body.providers.find(x => x.id === 'anthropic')!;
  const db = () => getDb(testEnv);

  /** Like stubUpstreams, but records whether the key's row existed when the tracker was called. */
  function stubWithRowCheck(trackerStatus: () => number) {
    const seen: Array<{ method: string; rowExisted: boolean; removalPending?: boolean }> = [];
    const calls = stubUpstreams();
    const inner = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      // The usage check reads settings before a removal; it is not a key push.
      if (url === 'http://tracker.test/api/settings') return inner(input, init);
      if (url.startsWith('http://tracker.test')) {
        const rows = await db()`SELECT 1 FROM ai_provider_keys WHERE provider = 'anthropic'`;
        const pending = await db()`SELECT 1 FROM ai_provider_key_removals WHERE provider = 'anthropic'`;
        seen.push({ method: init?.method ?? 'GET', rowExisted: rows.length > 0, removalPending: pending.length > 0 });
        calls.push({ url, method: init?.method ?? 'GET', headers: new Headers(init?.headers), body: typeof init?.body === 'string' ? init.body : null });
        return new Response('{}', { status: trackerStatus() });
      }
      return inner(input, init);
    }));
    return { seen, calls };
  }

  it('stores the key before pushing it, then records the push', async () => {
    const { seen } = stubWithRowCheck(() => 200);
    expect((await put()).body).toMatchObject({ ok: true, trackerSynced: true });
    expect(seen).toEqual([{ method: 'PUT', rowExisted: true, removalPending: false }]);
    expect((await db()`SELECT tracker_synced FROM ai_provider_keys`)[0]).toEqual({ tracker_synced: true });
  });

  it('deletes the key and records the removal before the push, and keeps an unconfirmed one for a retry', async () => {
    let tracker = 200;
    const { seen, calls } = stubWithRowCheck(() => tracker);
    await put();
    tracker = 503;
    const r = await del();
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ trackerSynced: false });
    expect(seen.at(-1)).toEqual({ method: 'DELETE', rowExisted: false, removalPending: true });
    expect(await db()`SELECT 1 FROM ai_provider_keys`).toHaveLength(0);
    expect(await status()).toMatchObject({ source: null, configured: false, trackerSynced: false });

    // Still down: the removal stays pending.
    expect((await sync()).body).toMatchObject({ trackerSynced: false });
    expect(await db()`SELECT provider FROM ai_provider_key_removals`).toEqual([{ provider: 'anthropic' }]);

    tracker = 200;
    const retried = await sync();
    expect(retried.body).toMatchObject({ ok: true, trackerSynced: true });
    expect(calls.at(-1)).toMatchObject({ method: 'DELETE', url: 'http://tracker.test/api/llm-keys/anthropic' });
    expect(await db()`SELECT 1 FROM ai_provider_key_removals`).toHaveLength(0);
    expect((await status()).trackerSynced).toBeNull();
    expect((await sync()).status).toBe(404);
  });

  it('clears the removal once the tracker confirms it', async () => {
    const { seen } = stubWithRowCheck(() => 200);
    await put();
    expect((await del()).body).toMatchObject({ ok: true, trackerSynced: true });
    expect(seen.at(-1)).toEqual({ method: 'DELETE', rowExisted: false, removalPending: true });
    expect(await db()`SELECT 1 FROM ai_provider_key_removals`).toHaveLength(0);
    expect((await status()).trackerSynced).toBeNull();
  });

  it('a new save supersedes a pending removal', async () => {
    let tracker = 503;
    stubWithRowCheck(() => tracker);
    await put();
    await del();
    tracker = 200;
    await put();
    expect(await db()`SELECT 1 FROM ai_provider_key_removals`).toHaveLength(0);
    expect((await status()).trackerSynced).toBe(true);
  });

  /**
   * Holds the next tracker push of `method` until `release` is called, and
   * answers every other push with 200.
   */
  function stubHeldPush(method: 'PUT' | 'DELETE') {
    const calls = stubUpstreams();
    const inner = globalThis.fetch;
    let release!: () => void;
    const released = new Promise<void>((r) => { release = r; });
    let reached!: () => void;
    const held = new Promise<void>((r) => { reached = r; });
    let holding = true;
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.startsWith('http://tracker.test/api/llm-keys/')) {
        calls.push({ url, method: init?.method ?? 'GET', headers: new Headers(init?.headers), body: typeof init?.body === 'string' ? init.body : null });
        if (holding && init?.method === method) {
          holding = false;
          reached();
          await released;
        }
        return new Response('{}', { status: 200 });
      }
      return inner(input, init);
    }));
    return { calls, held, release };
  }

  it('a removal retry that lands after a new save leaves that key offered for a re-push', async () => {
    let tracker = 503;
    stubWithRowCheck(() => tracker);
    await put();
    await del();
    expect(await db()`SELECT provider FROM ai_provider_key_removals`).toEqual([{ provider: 'anthropic' }]);
    tracker = 200;

    const { held, release } = stubHeldPush('DELETE');
    const retry = sync();
    await held;
    // Saved and pushed while the retry's DELETE is still out.
    expect((await put()).body).toMatchObject({ trackerSynced: true });
    release();
    expect((await retry).body).toMatchObject({ trackerSynced: true });

    // The tracker took the DELETE last, so it holds no key: Retry must be offered.
    expect((await db()`SELECT tracker_synced FROM ai_provider_keys`)[0]).toEqual({ tracker_synced: false });
    expect(await db()`SELECT 1 FROM ai_provider_key_removals`).toHaveLength(0);
  });

  it('a key push that lands after a removal records a removal to push again', async () => {
    const { calls, held, release } = stubHeldPush('PUT');
    const save = put();
    await held;
    // Removed, with its own push confirmed, while the save's PUT is still out.
    expect((await del()).body).toMatchObject({ ok: true, trackerSynced: true });
    expect(await db()`SELECT 1 FROM ai_provider_key_removals`).toHaveLength(0);
    release();
    await save;

    expect(await db()`SELECT 1 FROM ai_provider_keys`).toHaveLength(0);
    expect(await db()`SELECT provider FROM ai_provider_key_removals`).toEqual([{ provider: 'anthropic' }]);
    expect((await sync()).body).toMatchObject({ ok: true, trackerSynced: true });
    expect(calls.at(-1)).toMatchObject({ method: 'DELETE', url: 'http://tracker.test/api/llm-keys/anthropic' });
    expect(await db()`SELECT 1 FROM ai_provider_key_removals`).toHaveLength(0);
  });

  it('a key push recorded while the removal push is out keeps the removal to push again', async () => {
    stubUpstreams();
    const inner = globalThis.fetch;
    const gates = new Map<string, { reached: Promise<void>; release: () => void; arrive: () => void; open: Promise<void> }>();
    for (const m of ['PUT', 'DELETE']) {
      let arrive!: () => void; let release!: () => void;
      const reached = new Promise<void>((r) => { arrive = r; });
      const open = new Promise<void>((r) => { release = r; });
      gates.set(m, { reached, release, arrive, open });
    }
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.startsWith('http://tracker.test/api/llm-keys/')) {
        const gate = gates.get(init?.method ?? 'GET');
        if (gate) { gate.arrive(); await gate.open; }
        return new Response('{}', { status: 200 });
      }
      return inner(input, init);
    }));

    const save = put();
    await gates.get('PUT')!.reached;
    const removal = del();
    await gates.get('DELETE')!.reached;
    // The save's PUT lands after the removal's DELETE was sent, and is
    // recorded before the DELETE's answer comes back.
    gates.get('PUT')!.release();
    await save;
    gates.get('DELETE')!.release();
    expect((await removal).body).toMatchObject({ ok: true, trackerSynced: true });

    expect(await db()`SELECT provider FROM ai_provider_key_removals`).toEqual([{ provider: 'anthropic' }]);
  });

  it('re-pushes a saved key the tracker missed', async () => {
    let tracker = 503;
    const { calls } = stubWithRowCheck(() => tracker);
    expect((await put()).body).toMatchObject({ trackerSynced: false });
    expect((await status()).trackerSynced).toBe(false);
    tracker = 200;
    expect((await sync()).body).toEqual({ ok: true, trackerSynced: true });
    const push = calls.at(-1)!;
    expect(push.method).toBe('PUT');
    expect(JSON.parse(push.body!)).toEqual({ key: KEY });
    expect((await status()).trackerSynced).toBe(true);
  });

  it('offers a re-push when the tracker holds another key than the one saved', async () => {
    stubUpstreams();
    expect((await put()).body).toMatchObject({ trackerSynced: true });
    const syncedWhen = async (res: () => Response | Promise<Response>) => {
      vi.stubGlobal('fetch', vi.fn(async () => res()));
      const r = await api<{ providers: Array<{ id: string; trackerSynced: boolean | null }> }>(
        'GET', '/api/ai/providers', { token, env: TRACKER });
      expect(r.status).toBe(200);
      return r.body.providers.find(x => x.id === 'anthropic')!.trackerSynced;
    };
    const holds = (last4: string | null) => () => Response.json({ keys: [{ provider: 'anthropic', last4 }] });
    expect(await syncedWhen(holds('1234'))).toBe(true);
    expect(await syncedWhen(holds('8fc5'))).toBe(false);
    expect(await syncedWhen(holds(null))).toBe(false);
    // A tracker that can't say leaves the recorded push standing.
    expect(await syncedWhen(() => new Response('{}', { status: 503 }))).toBe(true);
    expect(await syncedWhen(() => Response.json({}))).toBe(true);
    expect(await syncedWhen(() => { throw new Error('down'); })).toBe(true);
  });

  it('never changes the tracker from a copy of prod: not on save, retry or removal', async () => {
    const calls = stubUpstreams();
    await db()`CREATE TABLE env_marker (name TEXT PRIMARY KEY)`;
    try {
      const refused = { ok: true, trackerSynced: false, trackerError: expect.stringMatching(/copy of production/) };
      expect((await put()).body).toMatchObject(refused);
      expect((await sync()).body).toMatchObject(refused);
      expect((await del()).body).toMatchObject(refused);
      expect(calls.filter(c => c.url.includes('/api/llm-keys'))).toEqual([]);
    } finally {
      await db()`DROP TABLE env_marker`;
    }
  });

  it('refuses to remove a key a saved model still needs, env key or not', async () => {
    stubUpstreams();
    await put();
    await db()`
      INSERT INTO workspace_settings (key, value) VALUES
        ('ai_models', ${db().json({ default: 'anthropic:claude-sonnet-5-5', scan: 'anthropic:claude-sonnet-5-5' })}),
        ('po_ai_review', ${db().json({ enabled: true, model: 'anthropic:claude-sonnet-5-5' })})
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    const r = await del();
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/Settings ▸ AI models \(Default model, Label scan\)/);
    expect(r.body.error).toMatch(/AI review of purchase orders/);
    expect(await db()`SELECT 1 FROM ai_provider_keys`).toHaveLength(1);

    await db()`UPDATE workspace_settings SET value = ${db().json({ default: null })} WHERE key = 'ai_models'`;
    expect((await del()).status).toBe(409);

    expect((await del({ ...TRACKER, ANTHROPIC_API_KEY: 'env-key' })).status).toBe(409);

    await db()`DELETE FROM workspace_settings WHERE key = 'ai_models'`;
    await db()`UPDATE workspace_settings SET value = ${db().json({ enabled: false, model: null })} WHERE key = 'po_ai_review'`;
    expect((await del()).status).toBe(200);
  });

  it("refuses to remove a key the Reddit tracker's live model runs on", async () => {
    const calls = stubUpstreams({ trackerSettings: { ...TRACKER_SETTINGS, llm_model: 'anthropic:claude-sonnet-5-5' } });
    await put();
    const r = await del();
    expect(r.status).toBe(409);
    expect(r.body.usedBy).toEqual(['Monitors ▸ Reddit (live model)']);
    expect(r.body.error).toMatch(/still picked on Monitors ▸ Reddit \(live model\)/);
    expect(await db()`SELECT 1 FROM ai_provider_keys`).toHaveLength(1);
    expect(calls.filter(c => c.method === 'DELETE')).toHaveLength(0);
    expect(calls.find(c => c.url === 'http://tracker.test/api/settings')!.headers.get('authorization')).toBe('Bearer tracker-token');
  });

  it('names the candidate model too, but only while a candidate prompt is on trial', async () => {
    const idle = { ...TRACKER_SETTINGS, candidate_llm_model: 'anthropic:claude-sonnet-5-5' };
    stubUpstreams({ trackerSettings: { ...idle, llm_model: 'anthropic:claude-haiku-5-5', candidate_eval_prompt: 'Judge it.' } });
    await put();
    expect((await del()).body.usedBy).toEqual(['Monitors ▸ Reddit (live model, candidate model)']);

    stubUpstreams({ trackerSettings: idle });
    expect((await del()).status).toBe(200);
  });

  it('refuses to remove a key while the tracker cannot be read', async () => {
    stubUpstreams();
    await put();
    const calls = stubUpstreams({ tracker: 500, trackerSettings: null });
    const r = await del();
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('trackerUnknown');
    expect(r.body.error).toMatch(/the tracker answered 500/);
    expect(await db()`SELECT 1 FROM ai_provider_keys`).toHaveLength(1);
    expect(calls.filter(c => c.method === 'DELETE')).toHaveLength(0);

    // An answer without the live model is not a "no".
    stubUpstreams({ trackerSettings: {} });
    expect((await del()).body).toMatchObject({ code: 'trackerUnknown' });

    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('ECONNREFUSED'); }));
    expect((await del()).body.error).toMatch(/the tracker is unreachable/);
    expect(await db()`SELECT 1 FROM ai_provider_keys`).toHaveLength(1);
  });

  it('skips the tracker check when no tracker is configured', async () => {
    const calls = stubUpstreams();
    await put({});
    calls.length = 0;
    const r = await del({});
    expect(r.status).toBe(200);
    expect(calls.filter(c => c.url.startsWith('http://tracker.test'))).toHaveLength(0);
    expect(await db()`SELECT 1 FROM ai_provider_keys`).toHaveLength(0);
  });

  it('shows a saved key it cannot unseal as not configured', async () => {
    await db()`INSERT INTO ai_provider_keys (provider, sealed, last4, tracker_synced) VALUES ('anthropic', 'v1.a.b.c', 'abcd', TRUE)`;
    expect(await status()).toMatchObject({ source: 'ui', configured: false, unreadable: true });
    expect((await sync()).status).toBe(409);
  });
});

describe('PATCH /api/workspace key-checks every model it saves', () => {
  beforeEach(async () => {
    await resetDb();
    invalidateAiKeys();
  });

  it("refuses a PO review model whose provider has no key", async () => {
    const { token } = await loginAs(ALEX);
    const r = await api<{ error: string }>('PATCH', '/api/workspace', {
      token, body: { po_ai_review: { enabled: true, model: 'anthropic:claude-sonnet-5-5' } },
    });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/No Anthropic \(Claude\) API key/);
    // A key only in env no longer counts.
    const envOnly = await api('PATCH', '/api/workspace', {
      token, env: { ANTHROPIC_API_KEY: 'k' }, body: { po_ai_review: { enabled: true, model: 'anthropic:claude-sonnet-5-5' } },
    });
    expect(envOnly.status).toBe(400);
    await seedAiKey(getDb(testEnv), testEnv, 'anthropic', 'k');
    const ok = await api('PATCH', '/api/workspace', {
      token, body: { po_ai_review: { enabled: true, model: 'anthropic:claude-sonnet-5-5' } },
    });
    expect(ok.status).toBe(200);
    expect((await api('PATCH', '/api/workspace', { token, body: { po_ai_review: { enabled: true, model: null } } })).status).toBe(200);
  });
});

describe('production with no AI key anywhere', () => {
  beforeEach(() => invalidateAiKeys());
  it('refuses an AI read instead of serving stub data', async () => {
    await expect(featureProvider({ NODE_ENV: 'production' } as Env, 'scan')).rejects.toThrow(NO_KEY_ERROR);
  });
  it('still uses the stub in dev and CI', async () => {
    expect(await featureProvider({} as Env, 'scan')).toBe('stub');
  });
});

describe('a key change never moves a feature to another provider', () => {
  let token: string;
  beforeEach(async () => {
    await resetDb();
    invalidateAiKeys();
    invalidateAiModelsSetting();
    _resetForTests();
    ({ token } = await loginAs(ALEX));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    invalidateAiKeys();
    invalidateAiModelsSetting();
  });

  const db = () => getDb(testEnv);
  type Saved = { ok?: boolean; defaultModel?: string; modelListUnavailable?: boolean; error?: string };
  const put = (provider: string, key = KEY) =>
    api<Saved>('PUT', `/api/ai/keys/${provider}`, { token, env: TRACKER, body: { key } });
  const savedDefault = async () =>
    (await db()<{ value: { default?: string | null } }[]>`
      SELECT value FROM workspace_settings WHERE key = 'ai_models'`)[0]?.value.default;

  /** stubUpstreams, plus OpenRouter's key check and catalogue, and OpenAI's model list. */
  function stubAll({ openai = 200 } = {}) {
    stubUpstreams();
    const inner = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const json = (status: number, body: unknown) =>
        new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
      if (url.startsWith('https://openrouter.ai/')) return json(200, { data: [] });
      if (url.startsWith('https://api.openai.com/')) {
        if (openai !== 200) {
          return json(openai, { error: { message: 'You have insufficient permissions for this operation.', type: 'invalid_request_error' } });
        }
        return json(200, { object: 'list', data: [{ id: 'gpt-6-luna', object: 'model', created: 0, owned_by: 'openai' }] });
      }
      return inner(input, init);
    }));
  }

  it('adding a second key leaves every unpinned feature on the model it used', async () => {
    stubAll();
    await seedAiKey(db(), testEnv, 'anthropic', 'a');
    const r = await put('openrouter', 'sk-or-second');
    expect(r.status).toBe(200);
    expect(r.body.defaultModel).toBe('anthropic:claude-sonnet-5-5');
    expect(await resolveModel(testEnv, { feature: 'scan' })).toBe('anthropic:claude-sonnet-5-5');
    expect(await savedDefault()).toBe('anthropic:claude-sonnet-5-5');
  });

  it('the first key writes no default', async () => {
    stubAll();
    const r = await put('anthropic');
    expect(r.status).toBe(200);
    expect('defaultModel' in r.body).toBe(false);
    expect(await db()`SELECT 1 FROM workspace_settings WHERE key = 'ai_models'`).toHaveLength(0);
    expect(await resolveModel(testEnv, { feature: 'scan' })).toBe('anthropic:claude-sonnet-5-5');
    // Saved again with no other provider keyed: still nothing to pin.
    expect('defaultModel' in (await put('anthropic')).body).toBe(false);
  });

  it('a chosen default is never overwritten by a key save', async () => {
    stubAll();
    await seedAiKey(db(), testEnv, 'anthropic', 'a');
    await db()`INSERT INTO workspace_settings (key, value) VALUES ('ai_models', ${db().json({ default: 'anthropic:claude-haiku-5-5' })})`;
    const r = await put('openrouter', 'sk-or-second');
    expect('defaultModel' in r.body).toBe(false);
    expect(await savedDefault()).toBe('anthropic:claude-haiku-5-5');
  });

  it('saves an OpenAI key that may not list models, and says so', async () => {
    stubAll({ openai: 403 });
    const r = await put('openai', 'sk-proj-restricted');
    expect(r.status).toBe(200);
    expect(r.body.modelListUnavailable).toBe(true);
    expect(await db()`SELECT 1 FROM ai_provider_keys WHERE provider = 'openai'`).toHaveLength(1);
  });

  it('still refuses an OpenAI key the provider does not know', async () => {
    stubAll({ openai: 401 });
    const r = await put('openai', 'sk-wrong');
    expect(r.status).toBe(400);
    expect(await db()`SELECT 1 FROM ai_provider_keys`).toHaveLength(0);
  });

  it('refuses an Anthropic key on a 403', async () => {
    stubUpstreams({ anthropic: 403 });
    expect((await put('anthropic')).status).toBe(400);
    expect(await db()`SELECT 1 FROM ai_provider_keys`).toHaveLength(0);
  });

  const del = (provider: string) =>
    api<{ ok?: boolean; error?: string; usedBy?: string[] }>('DELETE', `/api/ai/keys/${provider}`, { token, env: TRACKER });

  it('the first key can be removed again in one step', async () => {
    stubAll();
    await put('anthropic');
    expect((await del('anthropic')).status).toBe(200);
    expect(await db()`SELECT 1 FROM workspace_settings WHERE key = 'ai_models'`).toHaveLength(0);
  });

  it('removing the key the unwritten default runs on is refused, and writes the default down', async () => {
    stubAll();
    await seedAiKey(db(), testEnv, 'openrouter', 'o');
    await seedAiKey(db(), testEnv, 'anthropic', 'a');
    const r = await del('openrouter');
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/Default model/);
    expect(await savedDefault()).toBe('openai/gpt-6-luna');
    expect(await db()`SELECT 1 FROM ai_provider_keys WHERE provider = 'openrouter'`).toHaveLength(1);
    // The other provider's key goes freely: nothing runs on it.
    expect((await del('anthropic')).status).toBe(200);
    expect(await resolveModel(testEnv, { feature: 'scan' })).toBe('openai/gpt-6-luna');
  });

  it('a model saved in the same moment as a key removal loses to it', async () => {
    stubAll();
    for (let round = 0; round < 20; round++) {
      await db()`DELETE FROM workspace_settings WHERE key = 'ai_models'`;
      await db()`DELETE FROM ai_provider_key_removals`;
      await seedAiKey(db(), testEnv, 'anthropic', 'a');
      const [removed, patched] = await Promise.all([
        del('anthropic'),
        api('PATCH', '/api/workspace', { token, body: { ai_models: { default: null, scan: 'anthropic:claude-sonnet-5-5' } } }),
      ]);
      const keyThere = (await db()`SELECT 1 FROM ai_provider_keys WHERE provider = 'anthropic'`).length > 0;
      const outcome = [removed.status, patched.status, keyThere];
      expect([[409, 200, true], [200, 400, false]], `round ${round}`).toContainEqual(outcome);
    }
  });

  it('PATCH reads the key table, not a 30 s old cache', async () => {
    await seedAiKey(db(), testEnv, 'anthropic', 'a');
    expect((await aiKeys(testEnv)).anthropic).toBe('a');
    // Removed behind the cache's back, as another instance's DELETE would.
    await db()`DELETE FROM ai_provider_keys`;
    const r = await api<{ error: string }>('PATCH', '/api/workspace', {
      token, body: { ai_models: { default: null, scan: 'anthropic:claude-sonnet-5-5' } },
    });
    expect(r.status).toBe(400);
    expect(await db()`SELECT 1 FROM workspace_settings WHERE key = 'ai_models'`).toHaveLength(0);
  });
});
