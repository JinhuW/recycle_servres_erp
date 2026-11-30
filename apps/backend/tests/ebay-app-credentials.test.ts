import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDb, getTestDb } from './helpers/db';
import { api, testEnv } from './helpers/app';
import { loginAs, ALEX, EBAY, MARCUS } from './helpers/auth';
import { EBAY_APP, seedEbayApp } from './helpers/ebay';
import { importEnvEbayApp } from '../src/ebay/appCredentials';
import { ebayConfig, invalidateEbayConfig } from '../src/ebay/config';
import { ebayTokenCache } from '../src/ebay/connection';
import { syncEbayOrders } from '../src/ebay/sync';
import { ebayAppKey, ebayKey, seal, unseal } from '../src/lib/sealed';
import type { Env } from '../src/types';

// Settings ▸ eBay ▸ eBay developer app: the keys are saved on the page, sealed,
// and read from the database only. eBay is never reached: global fetch answers
// the token endpoint from a script and records what was sent.

const env = testEnv as Env;
const PRD = { clientId: 'RecycleS-erp-PRD-abc', clientSecret: 'PRD-secret', ruName: 'Recycle_Servers-RecycleS-erp-PR-xyz' }; // pragma: allowlist secret
const BODY = { ...EBAY_APP };

type Call = { host: string; path: string; body: string; auth: string | null };
let calls: Call[] = [];
let token: () => Response;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(async () => {
  await resetDb();
  invalidateEbayConfig();
  ebayTokenCache.clear();
  calls = [];
  token = () => json({ access_token: 'app-token', expires_in: 7200, token_type: 'Application Access Token' });
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({
      host: url.host, path: url.pathname, body: String(init?.body ?? ''),
      auth: new Headers(init?.headers).get('Authorization'),
    });
    if (url.pathname === '/identity/v1/oauth2/token') return token();
    if (url.pathname === '/sell/fulfillment/v1/order') return json({ orders: [], total: 0, offset: 0, limit: 200 });
    throw new Error(`unexpected eBay call ${url}`);
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  invalidateEbayConfig();
});

const row = async () => (await getTestDb()<{
  environment: string; client_id: string; client_secret_enc: string; client_secret_last4: string; ru_name: string;
  updated_by: string | null;
}[]>`SELECT * FROM ebay_app_credentials`)[0];
const marker = async () =>
  (await getTestDb()<{ value: Record<string, unknown> }[]>`SELECT value FROM workspace_settings WHERE key = 'ebay_env_imported'`)[0]?.value;
const put = (t: string, body: Record<string, unknown>) =>
  api<Record<string, unknown> & { error?: string }>('PUT', '/api/ebay/app', { token: t, body });
async function connectAccount() {
  await getTestDb()`
    INSERT INTO ebay_connection (id, environment, refresh_token_sealed, refresh_token_expires_at)
    VALUES (1, 'sandbox', ${seal('refresh', ebayKey(env)!)}, NOW() + INTERVAL '1 year')`;
}

describe('eBay developer app keys', () => {
  it('saving the keys configures eBay without a restart, and never returns the secret', async () => {
    const { token: t } = await loginAs(ALEX);
    const before = await api<{ configured: boolean; environment: string | null }>('GET', '/api/ebay/connection', { token: t });
    expect(before.body).toMatchObject({ configured: false, environment: null });
    expect((await api<{ saved: boolean }>('GET', '/api/ebay/app', { token: t })).body).toMatchObject({
      saved: false, configured: false, canStore: true, clientId: null,
    });

    const saved = await put(t, BODY);
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({
      ok: true, saved: true, configured: true, environment: 'sandbox', clientId: BODY.clientId,
      secretLast4: 'cret', ruName: BODY.ruName,
    });
    expect(saved.body).not.toHaveProperty('clientSecret');
    expect(JSON.stringify(saved.body)).not.toContain(BODY.clientSecret);

    // Tested against the sandbox host with the pair itself, before it was stored.
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ host: 'api.sandbox.ebay.com', path: '/identity/v1/oauth2/token' });
    expect(calls[0].body).toContain('grant_type=client_credentials');
    expect(calls[0].auth).toBe('Basic ' + Buffer.from(`${BODY.clientId}:${BODY.clientSecret}`).toString('base64'));

    const stored = await row();
    expect(stored.client_secret_enc.startsWith('v1.')).toBe(true);
    expect(stored.client_secret_enc).not.toContain(BODY.clientSecret);
    expect(unseal(stored.client_secret_enc, ebayAppKey(env)!)).toBe(BODY.clientSecret);
    expect(stored.updated_by).not.toBeNull();

    const after = await api<{ configured: boolean; environment: string }>('GET', '/api/ebay/connection', { token: t });
    expect(after.body).toMatchObject({ configured: true, environment: 'sandbox' });
    const start = await api('GET', '/api/ebay/oauth/start', { token: t });
    expect(start.status).toBe(302);
    const to = new URL(start.headers.get('location')!);
    expect(to.origin).toBe('https://auth.sandbox.ebay.com');
    expect(to.searchParams.get('client_id')).toBe(BODY.clientId);
    expect(to.searchParams.get('redirect_uri')).toBe(BODY.ruName);

    const card = await api<Record<string, unknown>>('GET', '/api/ebay/app', { token: t });
    expect(JSON.stringify(card.body)).not.toContain(BODY.clientSecret);
    expect(JSON.stringify(card.body)).not.toContain(stored.client_secret_enc);
  });

  it('keys eBay refuses are not stored', async () => {
    const { token: t } = await loginAs(ALEX);
    token = () => json({ error: 'invalid_client', error_description: 'client authentication failed' }, 401);
    const r = await put(t, BODY);
    expect(r.status).toBe(400);
    expect(r.body.error).toContain('rejected');
    expect(r.body.error).toContain('invalid_client');
    expect(r.body.error).not.toContain(BODY.clientSecret);
    expect(await row()).toBeUndefined();
    expect((await api<{ configured: boolean }>('GET', '/api/ebay/connection', { token: t })).body.configured).toBe(false);
  });

  it('an unknown environment, or an App ID of the other keyset, is refused', async () => {
    const { token: t } = await loginAs(ALEX);
    expect((await put(t, { ...BODY, environment: 'prod' })).status).toBe(400);
    expect((await put(t, { ...BODY, environment: undefined })).status).toBe(400);
    expect((await put(t, { ...BODY, environment: 'production' })).status).toBe(400);
    expect((await put(t, { ...BODY, ...PRD, environment: 'sandbox' })).status).toBe(400);
    expect((await put(t, { ...BODY, clientId: 'has space' })).status).toBe(400);
    expect((await put(t, { ...BODY, ruName: '' })).status).toBe(400);
    expect((await put(t, { ...BODY, clientSecret: 'two words' })).status).toBe(400);
    expect((await put(t, { ...BODY, clientSecret: undefined })).status).toBe(400);
    expect(calls).toHaveLength(0);
    expect(await row()).toBeUndefined();
  });

  it('a blank Cert ID keeps the saved one', async () => {
    const { token: t } = await loginAs(ALEX);
    expect((await put(t, BODY)).status).toBe(200);
    const r = await put(t, { environment: 'sandbox', clientId: BODY.clientId, ruName: 'Another-RuName', clientSecret: '' });
    expect(r.status).toBe(200);
    const stored = await row();
    expect(stored.ru_name).toBe('Another-RuName');
    expect(unseal(stored.client_secret_enc, ebayAppKey(env)!)).toBe(BODY.clientSecret);
    // The kept secret is what was tested, too.
    expect(calls[1].auth).toBe('Basic ' + Buffer.from(`${BODY.clientId}:${BODY.clientSecret}`).toString('base64'));
    expect((await ebayConfig(env))?.ruName).toBe('Another-RuName');
  });

  it('the environment and App ID are fixed while an account is connected; removing is refused', async () => {
    const { token: t } = await loginAs(ALEX);
    await seedEbayApp();
    await connectAccount();

    const otherId = await put(t, { ...BODY, clientId: 'RecycleS-erp-SBX-other' });
    expect(otherId.status).toBe(409);
    expect(otherId.body.error).toContain('Disconnect');
    expect((await put(t, { ...BODY, ...PRD, environment: 'production' })).status).toBe(409);
    expect((await row()).client_id).toBe(BODY.clientId);
    expect((await put(t, { ...BODY, ruName: 'Corrected-RuName', clientSecret: undefined })).status).toBe(200);

    const kept = await api<{ usedBy: string[] }>('DELETE', '/api/ebay/app', { token: t });
    expect(kept.status).toBe(409);
    expect(kept.body.usedBy).toEqual(['eBay connection']);
    expect(await row()).toBeDefined();

    expect((await api('DELETE', '/api/ebay/connection', { token: t })).status).toBe(200);
    expect((await api('DELETE', '/api/ebay/app', { token: t })).status).toBe(200);
    expect(await row()).toBeUndefined();
    expect((await api<{ configured: boolean }>('GET', '/api/ebay/connection', { token: t })).body.configured).toBe(false);
    // With no account connected the keyset can be replaced outright.
    expect((await put(t, { ...BODY, ...PRD, environment: 'production' })).status).toBe(200);
    expect(calls.at(-1)!.host).toBe('api.ebay.com');
  });

  it('only managers', async () => {
    await seedEbayApp();
    for (const who of [MARCUS, EBAY]) {
      const { token: t } = await loginAs(who);
      expect((await api('GET', '/api/ebay/app', { token: t })).status).toBe(403);
      expect((await put(t, BODY)).status).toBe(403);
      expect((await api('DELETE', '/api/ebay/app', { token: t })).status).toBe(403);
    }
    expect(await row()).toBeDefined();
    expect(calls).toHaveLength(0);
  });

  it('a secret sealed under another key reads as not configured', async () => {
    const { token: t } = await loginAs(ALEX);
    await getTestDb()`
      INSERT INTO ebay_app_credentials (id, environment, client_id, client_secret_enc, client_secret_last4, ru_name)
      VALUES (1, 'sandbox', ${BODY.clientId}, ${seal(BODY.clientSecret, Buffer.alloc(32, 7))}, 'cret', ${BODY.ruName})`;
    expect(await ebayConfig(env)).toBeNull();
    expect((await api('GET', '/api/ebay/app', { token: t })).body).toMatchObject({ saved: true, configured: false, secretLast4: 'cret' });
    // A blank Cert ID has nothing to fall back on: it has to be pasted again.
    expect((await put(t, { ...BODY, clientSecret: '' })).status).toBe(400);
    expect((await put(t, BODY)).status).toBe(200);
    expect(await ebayConfig(env)).not.toBeNull();
  });

  it('the sync does nothing while unconfigured and picks the keys up on its next run', async () => {
    expect(await syncEbayOrders(env)).toMatchObject({ skipped: 'not_configured' });
    await seedEbayApp();
    expect(await syncEbayOrders(env)).toMatchObject({ skipped: 'not_connected' });
    await connectAccount();
    const ran = await syncEbayOrders(env);
    expect(ran.skipped).toBeUndefined();
    expect(calls.some(c => c.path === '/sell/fulfillment/v1/order')).toBe(true);
  });
});

describe('importing the old EBAY_* variables at boot', () => {
  const vars = (over: Partial<Env> = {}) => ({
    ...testEnv,
    EBAY_CLIENT_ID: PRD.clientId, EBAY_CLIENT_SECRET: PRD.clientSecret, EBAY_RU_NAME: PRD.ruName, EBAY_ENV: 'production',
    ...over,
  }) as Env;

  it('the env keys are imported once', async () => {
    const first = await importEnvEbayApp(vars());
    expect(first).toMatchObject({ imported: true });
    const stored = await row();
    expect(stored).toMatchObject({
      environment: 'production', client_id: PRD.clientId, ru_name: PRD.ruName, client_secret_last4: 'cret', updated_by: null,
    });
    expect(unseal(stored.client_secret_enc, ebayAppKey(env)!)).toBe(PRD.clientSecret);
    expect(await marker()).toMatchObject({ imported: true });
    expect(await ebayConfig(env)).toMatchObject({ environment: 'production', apiBase: 'https://api.ebay.com' });
    // No call to eBay: boot must not wait on it.
    expect(calls).toHaveLength(0);

    expect(await importEnvEbayApp(vars())).toBeNull();
    // Keys removed on the page stay removed: the variables are not read again.
    await getTestDb()`DELETE FROM ebay_app_credentials`;
    expect(await importEnvEbayApp(vars())).toBeNull();
    expect(await row()).toBeUndefined();
  });

  it('a typo in EBAY_ENV is refused, not read as sandbox, and leaves no marker', async () => {
    expect(await importEnvEbayApp(vars({ EBAY_ENV: 'prod' }))).toBeNull();
    expect(await row()).toBeUndefined();
    expect(await marker()).toBeUndefined();
    // A production App ID under "sandbox" is the same kind of mistake.
    expect(await importEnvEbayApp(vars({ EBAY_ENV: 'sandbox' }))).toBeNull();
    expect(await importEnvEbayApp(vars({ EBAY_ENV: undefined }))).toBeNull();
    expect(await marker()).toBeUndefined();

    // Fixed and redeployed, it imports.
    expect(await importEnvEbayApp(vars({ EBAY_ENV: ' Production ' }))).toMatchObject({ imported: true });
    expect((await row()).environment).toBe('production');
  });

  it('an unset EBAY_ENV still means sandbox, as it did while these were variables', async () => {
    const r = await importEnvEbayApp(vars({
      EBAY_CLIENT_ID: EBAY_APP.clientId, EBAY_CLIENT_SECRET: EBAY_APP.clientSecret, EBAY_RU_NAME: EBAY_APP.ruName,
      EBAY_ENV: undefined,
    }));
    expect(r).toMatchObject({ imported: true });
    expect((await row()).environment).toBe('sandbox');
  });

  it('keys saved on the page win over env', async () => {
    await seedEbayApp();
    expect(await importEnvEbayApp(vars())).toMatchObject({ imported: false, reason: 'already_saved' });
    expect(await row()).toMatchObject({ environment: 'sandbox', client_id: EBAY_APP.clientId });
    expect(await marker()).toMatchObject({ imported: false, reason: 'already_saved' });
  });

  it('nothing set, or only part of it, imports nothing and is not tried again', async () => {
    expect(await importEnvEbayApp(testEnv)).toMatchObject({ imported: false, reason: 'none_set' });
    await getTestDb()`DELETE FROM workspace_settings WHERE key = 'ebay_env_imported'`;
    expect(await importEnvEbayApp(vars({ EBAY_RU_NAME: ' ' }))).toMatchObject({ imported: false, reason: 'incomplete' });
    expect(await row()).toBeUndefined();
    expect(await importEnvEbayApp(vars())).toBeNull();
  });

  it('two boots at once import once', async () => {
    const both = await Promise.all([importEnvEbayApp(vars()), importEnvEbayApp(vars())]);
    expect(both.filter(Boolean)).toHaveLength(1);
    expect(await getTestDb()`SELECT 1 FROM ebay_app_credentials`).toHaveLength(1);
    expect(await getTestDb()`SELECT 1 FROM workspace_settings WHERE key = 'ebay_env_imported'`).toHaveLength(1);
  });

  it('without EBAY_KEY in production nothing is imported and no marker is written', async () => {
    expect(await importEnvEbayApp(vars({ NODE_ENV: 'production', EBAY_KEY: undefined }))).toBeNull();
    expect(await row()).toBeUndefined();
    expect(await marker()).toBeUndefined();
  });

  it('the marker can’t be written through the settings API', async () => {
    const { token: t } = await loginAs(ALEX);
    const r = await api('PATCH', '/api/workspace', { token: t, body: { ebay_env_imported: { imported: true } } });
    expect(r.status).toBe(400);
    expect(await marker()).toBeUndefined();
  });
});
