import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type {
  FbChatAccountsAnswer, FbChatDeviceRow, FbChatEnrollAnswer, FbChatRow, FbChatSyncAnswer, FbChatSyncPush,
} from '@recycle-erp/shared';
import { createOAuthClient } from '../src/oauth/clients';
import { generateSigningKey, signAccessToken } from '../src/oauth/tokens';
import { fbChatMediaFetchesSettled, setFbChatMediaFetchForTests } from '../src/services/fbChatMediaFetch';
import { setFbChatTelegramForTests } from '../src/services/fbChatTelegram';
import { api } from './helpers/app';
import { ALEX, loginAs } from './helpers/auth';
import { getTestDb, resetDb } from './helpers/db';

// Anyone may enroll a device and have it report any Facebook user id. These
// cover what approving such a request can and cannot do to an account another
// approved Chrome relays.

const ACCOUNT = { fbUid: '100042', label: 'Denver profile', extVersion: '0.1.0' };

const row = (direction: 'in' | 'out', text: string): FbChatRow => ({ direction, text, images: [] });
const sync = (account: FbChatSyncPush['account'] = ACCOUNT): FbChatSyncPush => ({
  account,
  thread: {
    fbThreadId: 't1',
    buyer: { name: 'John Smith', profileId: '555', location: null, joinedYear: null, rating: null, ratingCount: null },
    listing: { id: '9988', title: 'Dell R740 256GB' },
    rows: [row('in', 'Is this still available?')],
    full: true,
    complete: true,
  },
});

describe('Facebook chat: a request that names a connected account', () => {
  let token: string;
  let legacy: string;
  let ipSeq = 0;

  const get = <T>(path: string) => api<T>('GET', `/api/fb-chat/${path}`, { token });
  const post = <T = { error?: string }>(path: string, body?: unknown) => api<T>('POST', `/api/fb-chat/${path}`, { token, body });
  const push = <T>(path: string, body: unknown, bearer: string) =>
    api<T>('POST', `/api/fb-chat/push/${path}`, { body, headers: { authorization: `Bearer ${bearer}`, 'X-Requested-By': '' } });
  // Each from its own address: the open route allows five an hour from one.
  const enroll = async (body: unknown) =>
    (await api<FbChatEnrollAnswer>('POST', '/api/fb-chat/enroll', {
      body, headers: { 'X-Requested-By': '', 'X-Forwarded-For': `203.0.113.${++ipSeq}` },
    })).body;
  const deviceBearer = (e: FbChatEnrollAnswer) => `fbd_${e.deviceId}_${e.token}`;
  const devices = async () => (await get<{ devices: FbChatDeviceRow[] }>('devices')).body.devices;
  const listed = async (e: FbChatEnrollAnswer) => (await devices()).find((d) => d.id === e.deviceId)!;
  const account = async () => (await get<FbChatAccountsAnswer>('accounts')).body.accounts[0]!;
  const statusOf = async (e: FbChatEnrollAnswer) =>
    (await getTestDb()<{ status: string }[]>`SELECT status FROM fb_chat_devices WHERE id = ${e.deviceId}`)[0]!.status;
  const holder = async () =>
    (await getTestDb()<{ client_id: string | null }[]>`SELECT client_id FROM fb_chat_accounts WHERE fb_uid = ${ACCOUNT.fbUid}`)[0]!.client_id;
  const takeovers = () => getTestDb()<{ detail: Record<string, string>; alert: string | null }[]>`
    SELECT detail, alert FROM fb_chat_events WHERE kind = 'device_takeover'`;

  /** An approved Chrome relaying the account, and a request from another that claims its Facebook user. */
  async function owned() {
    const old = await enroll({ label: 'Old laptop', extVersion: '0.2.0' });
    expect((await post(`devices/${old.deviceId}/approve`)).status).toBe(200);
    expect((await push('sync', sync(), deviceBearer(old))).status).toBe(200);
    const fresh = await enroll({ label: 'Planted', extVersion: '0.3.0', fbUid: ACCOUNT.fbUid });
    const { id: accountId } = await account();
    const takeOver = (over: Record<string, unknown> = {}) => ({
      takeOver: { accountId, fromDeviceId: old.deviceId, fbUid: ACCOUNT.fbUid, code: fresh.code, ...over },
    });
    return { old, fresh, accountId, takeOver };
  }

  async function unchanged(old: FbChatEnrollAnswer, fresh: FbChatEnrollAnswer) {
    expect(await statusOf(old)).toBe('approved');
    expect(await statusOf(fresh)).toBe('pending');
    expect(await holder()).toBe(`device:${old.deviceId}`);
    expect(await takeovers()).toHaveLength(0);
    expect((await push('sync', sync(), deviceBearer(old))).status).toBe(200);
  }

  beforeAll(async () => {
    process.env.__TEST_OAUTH_KEY__ = await generateSigningKey();
    process.env.OAUTH_ISSUER_URL = 'http://localhost:8787';
  });

  beforeEach(async () => {
    await resetDb();
    const sql = getTestDb();
    const [manager] = await sql<{ id: string }[]>`SELECT id FROM users WHERE email = ${ALEX}`;
    const client = await createOAuthClient(sql, {
      name: 'ext', redirectUris: [], grantTypes: ['client_credentials'], scopes: ['fbchat:write'], createdBy: manager!.id, public: false,
    });
    legacy = await signAccessToken({
      OAUTH_ISSUER_URL: 'http://localhost:8787',
      OAUTH_SIGNING_KEY_CURRENT: process.env.__TEST_OAUTH_KEY__,
      OAUTH_ACCESS_TOKEN_TTL_SEC: '900',
    } as never, { clientId: client.clientId, userId: null, scopes: ['fbchat:write'] });
    token = (await loginAs(ALEX)).token;
    // Nothing here may reach Telegram or a photo's host.
    setFbChatTelegramForTests(async <T>() => true as T);
    setFbChatMediaFetchForTests(async () => new Response(null, { status: 404 }));
  });

  afterEach(async () => {
    setFbChatTelegramForTests(null);
    await fbChatMediaFetchesSettled();
    setFbChatMediaFetchForTests(null);
  });

  it('does not disconnect an approved Chrome on a request\'s word', async () => {
    const { old, fresh } = await owned();
    for (const body of [undefined, {}, { label: 'Renamed', startPaused: true }]) {
      const res = await post(`devices/${fresh.deviceId}/approve`, body);
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ error: 'takeover_required', detail: expect.any(String) });
    }
    await unchanged(old, fresh);
  });

  it('withholds the pairing code of a request that would replace an approved Chrome', async () => {
    const { old, fresh } = await owned();
    const other = await enroll({ label: 'Someone new', fbUid: '100999' });
    expect(await listed(fresh)).toMatchObject({
      code: null,
      matches_account: { no: 1, label: 'Denver profile', relayed_by: { id: old.deviceId, label: 'Old laptop', last_seen_at: expect.any(String) } },
    });
    expect((await listed(other)).code).toBe(other.code);
    // The Chrome relaying the account is not a request: its own row is as before.
    expect(await listed(old)).toMatchObject({ code: old.code, matches_account: null });
    // Still withheld after a manager denies it, since it can be approved again.
    await post(`devices/${fresh.deviceId}/reject`);
    expect((await listed(fresh)).code).toBeNull();
  });

  it('refuses a wrong pairing code', async () => {
    const { old, fresh, takeOver } = await owned();
    for (const code of ['AAAA-AAAA', '', old.code]) {
      const res = await post(`devices/${fresh.deviceId}/approve`, takeOver({ code }));
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ error: 'wrong_code' });
    }
    await unchanged(old, fresh);
  });

  it('refuses a malformed takeOver', async () => {
    const { old, fresh, takeOver } = await owned();
    for (const bad of [{ takeOver: 'yes' }, takeOver({ accountId: '1' }), takeOver({ code: 'A'.repeat(21) }), takeOver({ fbUid: 7 })]) {
      const res = await post(`devices/${fresh.deviceId}/approve`, bad);
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ error: 'invalid_request' });
    }
    await unchanged(old, fresh);
  });

  it('replaces the Chrome when the manager types the new one\'s code', async () => {
    const { old, fresh, accountId, takeOver } = await owned();
    const res = await post(`devices/${fresh.deviceId}/approve`, takeOver({ code: fresh.code.toLowerCase().replace('-', ' ') }));
    expect(res.status).toBe(200);
    expect(await statusOf(old)).toBe('revoked');
    expect(await statusOf(fresh)).toBe('approved');
    expect(await holder()).toBe(`device:${fresh.deviceId}`);
    expect(await account()).toMatchObject({ id: accountId, label: 'Denver profile', device: { id: fresh.deviceId } });
    const events = await takeovers();
    expect(events).toHaveLength(1);
    expect(events[0]!.detail).toMatchObject({ from_device: old.deviceId, to_device: fresh.deviceId });
    expect(events[0]!.alert).toContain('Planted');
    expect(events[0]!.alert).toContain('Old laptop');
    expect((await push<{ error: string }>('sync', sync(), deviceBearer(old))).body).toEqual({ error: 'device_rejected' });
    expect((await push<FbChatSyncAnswer>('sync', sync(), deviceBearer(fresh))).status).toBe(200);
    // Approved now, so its code shows again.
    expect((await listed(fresh)).code).toBe(fresh.code);
  });

  it('refuses when the request\'s Facebook user changed after the manager looked', async () => {
    const { old, fresh, takeOver } = await owned();
    const other = await enroll({ label: 'Bystander', fbUid: '100999' });
    // A pending device may say hello, and that is how it reports its user.
    expect((await push('device', { fbUid: ACCOUNT.fbUid }, deviceBearer(other))).status).toBe(200);
    // The manager looked at `fresh`; the same answer must not approve `other`.
    const res = await post(`devices/${other.deviceId}/approve`, takeOver({ fbUid: '100999', code: other.code }));
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: 'device_changed' });
    expect(await statusOf(other)).toBe('pending');
    await unchanged(old, fresh);
  });

  it('refuses a takeOver naming another device or account than the ones in play', async () => {
    const { old, fresh, accountId, takeOver } = await owned();
    for (const over of [{ fromDeviceId: 'aaaaaaaaaaaaaaaaaa' }, { accountId: accountId + 1 }, { fbUid: '100999' }]) {
      const res = await post(`devices/${fresh.deviceId}/approve`, takeOver(over));
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ error: 'device_changed' });
    }
    await unchanged(old, fresh);
  });

  it('refuses a takeOver once the Chrome it names no longer relays the account', async () => {
    const { old, fresh, takeOver } = await owned();
    expect((await post(`devices/${old.deviceId}/revoke`)).status).toBe(200);
    const res = await post(`devices/${fresh.deviceId}/approve`, takeOver());
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: 'device_changed' });
    expect(await statusOf(fresh)).toBe('pending');
  });

  it('reconnects with one click when nobody approved relays the account', async () => {
    const { old, fresh } = await owned();
    expect((await post(`devices/${old.deviceId}/revoke`)).status).toBe(200);
    expect(await listed(fresh)).toMatchObject({ code: fresh.code, matches_account: { relayed_by: null } });
    expect((await post(`devices/${fresh.deviceId}/approve`, {})).status).toBe(200);
    expect(await holder()).toBe(`device:${fresh.deviceId}`);
    expect(await takeovers()).toHaveLength(0);
    expect((await push('sync', sync(), deviceBearer(fresh))).status).toBe(200);
  });

  it('moves a legacy service client\'s account at approval as before', async () => {
    expect((await push('sync', sync(), legacy)).status).toBe(200);
    const fresh = await enroll({ label: 'New desktop', extVersion: '0.3.0', fbUid: ACCOUNT.fbUid });
    expect(await listed(fresh)).toMatchObject({ code: fresh.code, matches_account: { relayed_by: null } });
    expect((await post(`devices/${fresh.deviceId}/approve`, {})).status).toBe(200);
    expect(await holder()).toBe(`device:${fresh.deviceId}`);
  });

  it('approves a request for a new account exactly as before', async () => {
    const e = await enroll({ label: 'Office', extVersion: '0.3.0', fbUid: '100501' });
    expect((await listed(e)).code).toBe(e.code);
    expect((await post(`devices/${e.deviceId}/approve`, { label: 'Front desk', startPaused: true })).status).toBe(200);
    expect((await push('sync', sync({ fbUid: '100501', label: 'Office' }), deviceBearer(e))).status).toBe(200);
    expect(await account()).toMatchObject({ label: 'Front desk', paused: true, device: { id: e.deviceId } });
  });
});
