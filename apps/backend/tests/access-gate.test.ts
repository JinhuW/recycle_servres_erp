import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { ALL_ACCESS, type AccessKey } from '@recycle-erp/shared';
import app from '../src/index';
import { authMiddleware } from '../src/auth';
import type { SqlLike } from '../src/db';
import { forgetGateMode, gateAllows, gateMode, ruleFor } from '../src/lib/accessGate';
import type { Env, User } from '../src/types';
import { api, testEnv } from './helpers/app';
import { ALEX, EBAY, loginAs, MARCUS } from './helpers/auth';
import { getTestDb, resetDb } from './helpers/db';
import { fillParams, isSessionRoute, ZERO_UUID } from './helpers/routes';

type Method = Parameters<typeof api>[0];

const ROUTES: { method: Method; path: string }[] = [...new Map(app.routes
  .filter((r) => r.method !== 'ALL' && !r.path.includes('*'))
  .map((r) => [`${r.method} ${r.path}`, { method: r.method as Method, path: r.path }])).values()];

async function setMode(mode: 'log' | 'enforce'): Promise<void> {
  const sql = getTestDb();
  await sql`
    INSERT INTO workspace_settings (key, value) VALUES ('access_gate', ${sql.json(mode)})
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
  forgetGateMode();
}

/** Puts a member on a custom role holding exactly `access`. */
async function holdOnly(email: string, access: AccessKey[]): Promise<void> {
  const sql = getTestDb();
  await sql`INSERT INTO roles (id, name) VALUES ('r1', 'Test role') ON CONFLICT DO NOTHING`;
  await sql`DELETE FROM role_access WHERE role_id = 'r1'`;
  for (const a of access) await sql`INSERT INTO role_access (role_id, access) VALUES ('r1', ${a})`;
  await sql`UPDATE users SET role_id = 'r1' WHERE email = ${email}`;
}

async function refusals(mode: string): Promise<number> {
  const body = (await api<string>('GET', '/metrics')).body;
  const line = body.split('\n').find((l) => l.startsWith('access_gate_refusals_total{') && l.includes(`mode="${mode}"`));
  return line ? Number(line.split(' ').at(-1)) : 0;
}

/** Collects the gate's log lines from here on. */
function gateLines(): () => Record<string, unknown>[] {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
  return () => spy.mock.calls.map(([l]) => JSON.parse(String(l)) as Record<string, unknown>)
    .filter((l) => l.message === 'access gate would refuse');
}

const raw = (method: string, path: string, token?: string, headers: Record<string, string> = {}) =>
  app.fetch(new Request(`http://test${path}`, {
    method, headers: { 'X-Requested-By': 'recycle-erp', ...(token ? { Cookie: `at=${token}` } : {}), ...headers },
  }), testEnv);

/** The route a request path lands on, or null when no handler answers it. */
function routed(method: string, path: string): string | null {
  const [handlers] = app.router.match(method, app.getPath(new Request(`http://test${path}`)));
  for (const h of handlers) {
    const [, route] = h[0] as unknown as [unknown, { method: string; path: string }];
    if (route.method !== 'ALL') return route.path;
  }
  return null;
}

const person = (access: readonly AccessKey[], viewAccess = access) =>
  ({ role: 'purchaser', access: [...access], viewAccess: [...viewAccess] }) as unknown as User;

beforeAll(() => {
  // Coordinator and tracker proxies would otherwise call out of the process.
  vi.stubGlobal('fetch', async () => new Response('bad gateway', { status: 502 }));
});
afterAll(() => { vi.unstubAllGlobals(); });
afterEach(() => { vi.restoreAllMocks(); });

describe('the routes the gate judges by', () => {
  // It takes the first matched entry that is not ALL for the handler, so a
  // method's own route on a wildcard path would be judged in place of the real
  // one, and a handler registered for ALL would be passed over.
  it('no method has a route on a wildcard path', () => {
    expect(app.routes.filter((r) => r.method !== 'ALL' && r.path.includes('*')).map((r) => `${r.method} ${r.path}`)).toEqual([]);
  });

  it('what is registered for ALL is middleware, never a handler', () => {
    // Hono wraps a mounted router's entries; what it was given hangs off the wrapper.
    type Wrapped = { (...args: never[]): unknown; __COMPOSED_HANDLER?: Wrapped };
    const given = (h: Wrapped): Wrapped => (h.__COMPOSED_HANDLER ? given(h.__COMPOSED_HANDLER) : h);
    const all = app.routes.filter((r) => r.method === 'ALL');
    expect(all.length).toBeGreaterThan(10);
    expect(all.filter((r) => given(r.handler as unknown as Wrapped).length < 2).map((r) => r.path)).toEqual([]);

    // The arity misses a handler that names `next`, so the source is read too.
    const src = join(__dirname, '..', 'src');
    const found = (readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts'))
      .filter((f) => /\.all\(\s*['"`]|\.on\(\s*\[?[^)]*['"`]ALL['"`]|\.mount\(/.test(readFileSync(join(src, f), 'utf8')));
    expect(found).toEqual([]);
  });
});

describe('the rules', () => {
  it('every cookie route has a rule', () => {
    const unlisted = ROUTES
      .filter((r) => r.path.startsWith('/api/') && r.path !== '/api/health' && isSessionRoute(r.path))
      .filter((r) => !ruleFor(r.method, r.path))
      .map((r) => `${r.method} ${r.path}`);
    expect(unlisted).toEqual([]);
  });

  it('a prefix matches whole segments only', () => {
    expect(ruleFor('GET', '/api/orders-export')).toBeNull();
    expect(ruleFor('GET', '/api/orders')!.path).toBe('/api/orders');
    expect(ruleFor('GET', '/api/inventory/data')!.any).toEqual(['inventory_data.view']);
    expect(ruleFor('GET', '/api/inventory/database')!.path).toBe('/api/inventory');
    expect(ruleFor('GET', '/api/unknown')).toBeNull();
  });

  it('the longest path wins, among the rules for that kind of call', () => {
    expect(ruleFor('GET', '/api/workspace')!.any).toBe('shared');
    expect(ruleFor('HEAD', '/api/workspace')!.any).toBe('shared');
    expect(ruleFor('PATCH', '/api/workspace')!.any).toEqual(['settings.manage']);
    expect(ruleFor('GET', '/api/workspace/fx-rates')!.any).toContain('rmb.view');
    expect(ruleFor('POST', '/api/workspace/fx-rates')!.any).toEqual(['settings.manage']);
    expect(ruleFor('GET', '/api/members/names')!.any).toBe('shared');
    expect(ruleFor('GET', '/api/members')!.any).toEqual(['access.manage']);
  });

  it('reads go by viewAccess, writes by access', () => {
    const previewing = person(ALL_ACCESS, ['market.view']);
    expect(gateAllows(previewing, 'GET', '/api/orders')).toBe(false);
    expect(gateAllows(previewing, 'HEAD', '/api/orders')).toBe(false);
    expect(gateAllows(previewing, 'POST', '/api/orders')).toBe(true);
    expect(gateAllows(person(ALL_ACCESS), 'GET', '/api/unknown')).toBe(false);
  });

  it('home is for everyone but someone who only works the eBay desk', () => {
    expect(gateAllows(person([]), 'GET', '/api/home')).toBe(true);
    expect(gateAllows(person(['ebay.view']), 'GET', '/api/home')).toBe(false);
    expect(gateAllows(person(['ebay.view', 'market.view']), 'GET', '/api/home')).toBe(true);
    expect(gateAllows(person(ALL_ACCESS, ['ebay.view']), 'GET', '/api/home')).toBe(false);
  });
});

describe('the mode', () => {
  beforeEach(() => { forgetGateMode(); });
  afterEach(() => { vi.useRealTimers(); forgetGateMode(); });
  const answering = (value: unknown) =>
    vi.fn(async () => (value === undefined ? [] : [{ value }])) as unknown as SqlLike & ReturnType<typeof vi.fn>;
  const failing = () => vi.fn(async () => { throw new Error('db down'); }) as unknown as SqlLike & ReturnType<typeof vi.fn>;

  it('is log unless the setting says enforce', async () => {
    for (const [value, mode] of [[undefined, 'log'], ['log', 'log'], ['nonsense', 'log'], ['enforce', 'enforce']] as const) {
      forgetGateMode();
      expect(await gateMode(answering(value))).toBe(mode);
    }
  });

  it('is read once every 30 s, however many requests ask at once', async () => {
    vi.useFakeTimers();
    const sql = answering('enforce');
    await Promise.all([gateMode(sql), gateMode(sql), gateMode(sql)]);
    vi.advanceTimersByTime(29_000);
    await gateMode(sql);
    expect(sql).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_001);
    await gateMode(sql);
    expect(sql).toHaveBeenCalledTimes(2);
  });

  it('a failed read keeps the last known mode, and with none known logs only', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await gateMode(failing())).toBe('log');
    expect(spy).toHaveBeenCalledTimes(1);
    // Not kept: the next request asks again.
    expect(await gateMode(answering('enforce'))).toBe('enforce');
    vi.useFakeTimers();
    vi.advanceTimersByTime(31_000);
    expect(await gateMode(failing())).toBe('enforce');
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('a read that started before a change cannot bring the old mode back', async () => {
    let answer!: (rows: { value: string }[]) => void;
    const slow = (() => new Promise((r) => { answer = r; })) as unknown as SqlLike;
    const before = gateMode(slow);
    forgetGateMode();
    expect(await gateMode(answering('enforce'))).toBe('enforce');
    answer([{ value: 'log' }]);
    await before;
    expect(await gateMode(failing())).toBe('enforce');
  });
});

describe('on requests', () => {
  beforeEach(async () => { await resetDb(); });

  it('logging mode refuses nobody and records the would-be refusal', async () => {
    const { token } = await loginAs(MARCUS);
    await holdOnly(MARCUS, ['market.view']);
    const before = await refusals('log');
    const lines = gateLines();
    expect((await api('GET', '/api/orders', { token })).status).toBe(200);
    expect(await refusals('log')).toBe(before + 1);
    expect(lines()).toHaveLength(1);
    expect(lines()[0]).toMatchObject({ rule: '/api/orders', method: 'GET', roleId: 'r1' });
    expect(lines()[0]).not.toHaveProperty('previewing');
    // One the rules allow leaves no trace.
    expect((await api('GET', '/api/market', { token })).status).toBe(200);
    expect(lines()).toHaveLength(1);
  });

  it('a bare path registered twice is judged once, and no id reaches the log', async () => {
    const { token } = await loginAs(MARCUS);
    await holdOnly(MARCUS, []);
    const lines = gateLines();
    await api('GET', '/api/suppliers', { token });
    expect(lines()).toHaveLength(1);
    await api('GET', '/api/orders/PO-SECRET', { token });
    expect(JSON.stringify(lines()[1])).not.toContain('PO-SECRET');
  });

  it('enforcing refuses reads and writes', async () => {
    const { token } = await loginAs(MARCUS);
    await holdOnly(MARCUS, ['market.view']);
    await setMode('enforce');
    const before = await refusals('enforce');
    const read = await api('GET', '/api/orders', { token });
    expect([read.status, read.body]).toEqual([403, { error: 'Forbidden' }]);
    expect((await api('POST', '/api/orders/draft', { token, body: {} })).status).toBe(403);
    expect(await refusals('enforce')).toBe(before + 2);
    expect((await api('GET', '/api/market', { token })).status).toBe(200);
  });

  it('a member with no accesses reaches the shell and Home when enforcing', async () => {
    const { token } = await loginAs(MARCUS);
    await holdOnly(MARCUS, []);
    await setMode('enforce');
    for (const p of ['/api/me', '/api/home', '/api/lookups', '/api/notifications', '/api/members/names', '/api/workspace', '/api/warehouses']) {
      expect([p, (await api('GET', p, { token })).status]).toEqual([p, 200]);
    }
    expect((await api('PATCH', '/api/me/preferences', { token, body: { 'tweaks.density': 'compact' } })).status).toBe(200);
  });

  it('a path with no rule is refused when enforcing and only logged when logging, even for a manager', async () => {
    const other = new Hono<{ Bindings: Env; Variables: { user: User } }>();
    other.use('/api/not-listed/*', authMiddleware);
    other.get('/api/not-listed/:id', (c) => c.json({ ok: true }));
    const { token } = await loginAs(ALEX);
    const get = () => other.fetch(new Request('http://test/api/not-listed/77', { headers: { Cookie: `at=${token}` } }), testEnv);
    const lines = gateLines();
    expect((await get()).status).toBe(200);
    expect(lines()).toHaveLength(1);
    expect(lines()[0]).toMatchObject({ rule: null, route: '/api/not-listed/:id', roleId: 'manager' });
    expect(lines()[0]).not.toHaveProperty('previewing');

    await getTestDb()`UPDATE users SET preferences = '{"tweaks.rolePreview":"as_purchaser"}' WHERE email = ${ALEX}`;
    expect((await get()).status).toBe(200);
    expect(lines()[1]).toMatchObject({ rule: null, previewing: true });

    await setMode('enforce');
    expect((await get()).status).toBe(403);
  });

  it('HEAD is judged as the read it is, and a CORS preflight never meets the gate', async () => {
    const { token } = await loginAs(MARCUS);
    await holdOnly(MARCUS, ['market.view']);
    await setMode('enforce');
    expect((await raw('HEAD', '/api/orders', token)).status).toBe(403);
    expect((await raw('HEAD', '/api/market', token)).status).toBe(200);
    const before = await refusals('enforce');
    const pre = await raw('OPTIONS', '/api/orders', undefined, {
      Origin: 'http://localhost:5173', 'Access-Control-Request-Method': 'PATCH',
    });
    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    expect(pre.headers.get('access-control-allow-methods')).toContain('PATCH');
    expect(await refusals('enforce')).toBe(before);
  });

  it('the settings route cannot set the mode', async () => {
    const { token } = await loginAs(ALEX);
    for (const mode of ['enforce', 'log']) {
      expect((await api('PATCH', '/api/workspace', { token, body: { access_gate: mode } })).status).toBe(400);
    }
    expect(await getTestDb()`SELECT 1 FROM workspace_settings WHERE key = 'access_gate'`).toHaveLength(0);
  });
});

describe('every route', () => {
  // Found by asking, not from a list: what answers "Missing auth token" goes
  // through authMiddleware, wherever it is mounted.
  it('each one behind authMiddleware has a rule, and the rest are the known bearer and public ones', async () => {
    await resetDb();
    const noRule: string[] = [];
    const ungated: string[] = [];
    for (const { method, path } of ROUTES) {
      const r = await api<{ error?: string }>(method, fillParams(path), { body: method === 'GET' ? undefined : {} });
      if (r.status === 401 && r.body?.error === 'Missing auth token') {
        if (!ruleFor(method, path)) noRule.push(`${method} ${path}`);
      } else if (isSessionRoute(path)) ungated.push(`${method} ${path}`);
    }
    expect(noRule).toEqual([]);
    expect(ungated.sort()).toEqual([
      'GET /',
      'GET /.well-known/oauth-authorization-server',
      'GET /.well-known/oauth-authorization-server/api/mcp',
      'GET /.well-known/oauth-protected-resource',
      'GET /.well-known/oauth-protected-resource/api/mcp',
      'GET /api/health',
      'GET /metrics',
      'GET /oauth/authorize',
      'POST /api/fb-chat/enroll',
      'POST /api/market/values',
      'POST /oauth/register',
      'POST /oauth/revoke',
      'POST /oauth/token',
    ]);
  }, 120_000);

  it('no spelling of a path reaches a handler past its rule', async () => {
    await resetDb();
    const { token } = await loginAs(MARCUS);
    await holdOnly(MARCUS, []);
    await setMode('enforce');
    const spellings = (p: string): string[] => {
      const last = p.lastIndexOf('/');
      const code = (i: number) => `%${p.charCodeAt(i).toString(16)}`;
      return [
        p, `${p}/`, `${p}//`, `/${p}`, p.replace('/api/', '/api//'), `${p.slice(0, last)}/${p.slice(last)}`,
        p.toUpperCase(), `${p.slice(0, 5)}${p[5]!.toUpperCase()}${p.slice(6)}`,
        // The first letter after /api/, and the last segment's, percent-encoded once and twice.
        `${p.slice(0, 5)}${code(5)}${p.slice(6)}`,
        `${p.slice(0, last + 1)}${code(last + 1)}${p.slice(last + 2)}`,
        `${p.slice(0, 5)}%25${code(5).slice(1)}${p.slice(6)}`,
        `${p.slice(0, last)}%2F${p.slice(last + 1)}`, `${p}%2F`, `${p}%00`, `${p}%`, `${p};x`, `${p}?a=/api/me`, `${p}#/api/me`,
        `/api/me/..${p.slice(4)}`, `/api/me/%2e%2e${p.slice(4)}`,
      ];
    };
    const past: string[] = [];
    let reached = 0;
    for (const { method, path } of ROUTES) {
      const any = ruleFor(method, path)?.any;
      if (!path.startsWith('/api/') || !isSessionRoute(path) || !any || any === 'shared' || any === 'home') continue;
      if (path === '/api/market/values' || path === '/api/fb-chat/enroll') continue; // no session on these
      for (const p of spellings(fillParams(path))) {
        const to = routed(method, p);
        const target = to && ruleFor(method, to)?.any;
        if (!to || target === 'shared' || target === 'home') continue;
        reached++;
        const r = await raw(method, p, token);
        if (r.status !== 403) past.push(`${method} ${p} -> ${to} ${r.status}`);
      }
    }
    expect(past).toEqual([]);
    expect(reached).toBeGreaterThan(500);
  }, 120_000);

  it('an id that spells a listed path does not borrow its rule', async () => {
    await resetDb();
    const { token } = await loginAs(MARCUS);
    await holdOnly(MARCUS, ['sellorders.view', 'transfers.view', 'inventory_data.view']);
    await setMode('enforce');
    expect((await api('POST', '/api/market/lookup', { token, body: {} })).status).toBe(400);
    expect((await api('POST', '/api/market/lookup/ebay-refresh', { token, body: {} })).status).toBe(403);
    expect((await api('POST', '/api/market/%6cookup/ebay-refresh', { token, body: {} })).status).toBe(403);
    const lines = gateLines();
    await setMode('log');
    await api('GET', '/api/inventory/data/sell-orders', { token });
    expect(lines()[0]).toMatchObject({ rule: '/api/inventory' });
  });
});

// Reads are the baseline's (access-baseline.test.ts). Writes have no fixture:
// what logging lets through, enforcing has to as well.
describe('writes of the built-in roles', () => {
  const writes = ROUTES.filter((r) => r.method !== 'GET' && !r.path.startsWith('/oauth/token') && isSessionRoute(r.path)
    && r.path !== '/oauth/register' && r.path !== '/oauth/revoke');

  async function reachedIn(mode: 'log' | 'enforce'): Promise<Record<string, string[]>> {
    await resetDb();
    await setMode(mode);
    const walk = async (token: string) => {
      const out: string[] = [];
      for (const { method, path } of writes) {
        const r = await api(method, fillParams(path), { token, body: {} });
        if (r.status !== 403) out.push(`${method} ${path}`);
      }
      return out;
    };
    const marcus = await loginAs(MARCUS);
    const purchaser = await walk(marcus.token);
    const operator = await walk((await loginAs(EBAY)).token);
    const alex = await loginAs(ALEX);
    expect((await api('PATCH', `/api/members/${marcus.user.id}`, { token: alex.token, body: { ebayAccess: true } })).status).toBe(200);
    return { purchaser, operator, purchaserEbay: await walk(marcus.token) };
  }

  it('enforcing reaches exactly what logging does', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const log = await reachedIn('log');
    expect(await reachedIn('enforce')).toEqual(log);
    // One per area, so the comparison is not between two empty lists.
    expect(log.purchaser).toEqual(expect.arrayContaining([
      'POST /api/orders/draft', 'POST /api/orders/:id/advance', 'POST /api/orders/:id/lines/:lineId/photos',
      'PATCH /api/inventory/:id', 'POST /api/scan/label', 'POST /api/packages', 'POST /api/packages/:id/create-po',
      'POST /api/suppliers', 'POST /api/suppliers/adopt', 'POST /api/actions', 'POST /api/leads/reddit/:username/claim',
      'POST /api/market/lookup', 'POST /api/market/chips', 'POST /api/item-types', 'POST /api/facebook-pool/:no/take',
      'PATCH /api/me/preferences', 'POST /api/notifications/mark-read', 'POST /oauth/authorize/consent',
    ]));
    expect(log.operator).toEqual(expect.arrayContaining([
      'PATCH /api/ebay/listings/:id', 'POST /api/ebay/listings/:id/end', 'POST /api/ebay/listings/:id/sales',
      'POST /api/ebay/sales/:id/confirm', 'POST /api/notifications/mark-read', 'POST /api/client-errors',
    ]));
    expect(log.operator).not.toContain('POST /oauth/authorize/consent');
    expect(log.purchaserEbay).toEqual(expect.arrayContaining(['POST /api/orders/draft', 'POST /api/ebay/listings/:id/end']));
  }, 120_000);

  it('a purchaser works a draft PO and the operator their desk while enforcing', async () => {
    await resetDb();
    await setMode('enforce');
    const { token } = await loginAs(MARCUS);
    const draft = await api<{ id: string }>('POST', '/api/orders/draft', { token, body: {} });
    expect(draft.status).toBe(201);
    expect((await api('GET', `/api/orders/${draft.body.id}`, { token })).status).toBe(200);
    expect((await api('DELETE', `/api/orders/${draft.body.id}`, { token })).status).toBe(200);
    const op = await loginAs(EBAY);
    expect((await api('POST', `/api/ebay/sales/${ZERO_UUID}/dismiss`, { token: op.token, body: {} })).status).toBe(404);
    expect((await api('GET', '/api/home', { token: op.token })).status).toBe(403);
  });

  it('the eBay consent landing answers a non-manager the same in both modes', async () => {
    await resetDb();
    const { token } = await loginAs(MARCUS);
    const land = async () => (await raw('GET', '/api/ebay/oauth/callback?state=x', token)).headers.get('location');
    const logged = await land();
    expect(logged).toContain('state');
    await setMode('enforce');
    expect(await land()).toBe(logged);
  });
});
