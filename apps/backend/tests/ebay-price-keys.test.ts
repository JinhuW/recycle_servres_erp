import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDb, getTestDb } from './helpers/db';
import { api } from './helpers/app';
import { loginAs, ALEX, MARCUS } from './helpers/auth';
import { invalidateBrowseKeys } from '../src/ebay/appKeys';

// The eBay Browse app keys (/api/ebay/price-keys). eBay is never reached: fetch
// is stubbed to answer the token endpoint.

const CLIENT_ID = 'RecycleS-erp-PRD-abc';
const SECRET = 'PRD-secret-9f3a'; // pragma: allowlist secret

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

let tokenOk = true;

beforeEach(async () => {
  await resetDb();
  invalidateBrowseKeys();
  tokenOk = true;
  vi.stubGlobal('fetch', vi.fn(async () => (tokenOk
    ? json({ access_token: 'APP-TOKEN', expires_in: 7200, token_type: 'Application Access Token' })
    : json({ error: 'invalid_client', error_description: 'client authentication failed' }, 401))));
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('Settings ▸ eBay price keys', () => {
  it('tests, seals and never returns the secret', async () => {
    const { token } = await loginAs(ALEX);
    const r = await api<Record<string, unknown>>('PUT', '/api/ebay/price-keys', {
      token, body: { clientId: CLIENT_ID, clientSecret: SECRET },
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ source: 'stored', clientId: CLIENT_ID, secretLast4: '9f3a' });
    expect(JSON.stringify(r.body)).not.toContain(SECRET);
    const [row] = await getTestDb()`SELECT client_secret_enc FROM ebay_app_keys`;
    expect(row.client_secret_enc).not.toContain(SECRET);
  });

  it('refuses keys eBay refuses, and a non-manager', async () => {
    tokenOk = false;
    const { token } = await loginAs(ALEX);
    const bad = await api<{ error: string }>('PUT', '/api/ebay/price-keys', {
      token, body: { clientId: CLIENT_ID, clientSecret: 'wrong' },
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toContain('client authentication failed');
    expect(await getTestDb()`SELECT 1 FROM ebay_app_keys`).toHaveLength(0);

    const purchaser = await loginAs(MARCUS);
    expect((await api('GET', '/api/ebay/price-keys', { token: purchaser.token })).status).toBe(403);
  });
});
