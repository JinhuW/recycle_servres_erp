import { describe, it, expect } from 'vitest';
import app from '../src/index';
import { testEnv } from './helpers/app';

// Regression: a global 1 MiB body cap should reject oversized JSON payloads on
// non-upload routes before auth / route handlers process them.
describe('global JSON body-size limit', () => {
  const OVER_1MIB_SIZE = 1_048_577; // 1 MiB + 1 byte

  it('rejects a POST body over 1 MiB with 413 on a JSON route', async () => {
    // Build a body that is exactly over the 1 MiB threshold.
    // Wrap in a valid JSON object so Content-Type: application/json is honest.
    const bigValue = 'x'.repeat(OVER_1MIB_SIZE);
    const payload = JSON.stringify({ x: bigValue }); // > 1 MiB

    const res = await app.fetch(
      new Request('http://test/api/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-By': 'recycle-erp',
        },
        body: payload,
      }),
      testEnv,
    );
    expect(res.status).toBe(413);
    const body = await res.json() as { error: string };
    expect(body.error).toBe('Payload too large');
  });

  it('applies the 1 MiB cap to sell-order JSON routes (only the multipart endpoint is exempt)', async () => {
    const bigValue = 'x'.repeat(OVER_1MIB_SIZE);
    const res = await app.fetch(
      new Request('http://test/api/sell-orders', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-By': 'recycle-erp',
        },
        body: JSON.stringify({ x: bigValue }),
      }),
      testEnv,
    );
    expect(res.status).toBe(413);
  });

  it('keeps the account pool on the 1 MiB cap: an edit never carries a session', async () => {
    const res = await app.fetch(
      new Request('http://test/api/facebook-pool/1', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-Requested-By': 'recycle-erp' },
        body: JSON.stringify({ draft: { cookie: 'x'.repeat(OVER_1MIB_SIZE) } }),
      }),
      testEnv,
    );
    expect(res.status).toBe(413);
  });

  it('exempts only the Market price-import preview, not its JSON apply', async () => {
    const big = 'x'.repeat(OVER_1MIB_SIZE);
    const post = (path: string, body: string, contentType: string) => app.fetch(
      new Request(`http://test${path}`, {
        method: 'POST',
        headers: { 'Content-Type': contentType, 'X-Requested-By': 'recycle-erp' },
        body,
      }),
      testEnv,
    );
    // Unauthenticated, so a body that clears the cap stops at auth instead.
    const preview = await post('/api/market/price-import/preview', big, 'application/octet-stream');
    expect(preview.status).toBe(401);
    const apply = await post('/api/market/price-import/apply', JSON.stringify({ x: big }), 'application/json');
    expect(apply.status).toBe(413);
  });

  it('exempts the Review mode sell order sheet, not the PO routes beside it', async () => {
    const big = 'x'.repeat(OVER_1MIB_SIZE);
    const post = (path: string, body: string, contentType: string) => app.fetch(
      new Request(`http://test${path}`, {
        method: 'POST',
        headers: { 'Content-Type': contentType, 'X-Requested-By': 'recycle-erp' },
        body,
      }),
      testEnv,
    );
    const sheet = await post('/api/orders/PO-1/price-sheet/preview', big, 'application/octet-stream');
    expect(sheet.status).toBe(401);
    const beside = await post('/api/orders/PO-1/price-sheet', big, 'application/octet-stream');
    expect(beside.status).toBe(413);
  });

  it('lets a multipart file over 1 MiB reach the sell order and accounting upload routes', async () => {
    const form = new FormData();
    form.append('file', new File([new Uint8Array(OVER_1MIB_SIZE)], 'receipt.pdf', { type: 'application/pdf' }));
    const post = async (path: string) => {
      // FormData sets its own boundary, so the body is serialized first.
      const req = new Request(`http://test${path}`, { method: 'POST', body: form });
      const headers = new Headers(req.headers);
      headers.set('X-Requested-By', 'recycle-erp');
      return app.fetch(new Request(req, { headers }), testEnv);
    };
    for (const path of [
      '/api/sell-orders/SO-1/attachments',
      '/api/accounting/entries/AE-1/attachments',
      '/api/accounting/scan-receipt',
    ]) {
      // Unauthenticated, so a body that clears the cap stops at auth instead.
      const res = await post(path);
      expect(res.status, path).not.toBe(413);
      expect(res.status, path).toBe(401);
    }
  });

  it('lets a fleet worker save a browser session over 1 MiB, and only that worker route', async () => {
    const put = (path: string, size: number) => app.fetch(
      new Request(`http://test${path}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cookies: [], storage_state: { cookies: [], origins: [{ origin: 'https://www.facebook.com', localStorage: [], indexedDB: [{ blob: 'x'.repeat(size) }] }] } }),
      }),
      testEnv,
    );
    // No worker token, so a body that clears the cap stops at auth instead.
    expect((await put('/api/fleet/worker/session', 3 * OVER_1MIB_SIZE)).status).toBe(401);
    expect((await put('/api/fleet/worker/session', 16 * OVER_1MIB_SIZE)).status).toBe(413);
    expect((await put('/api/fleet/worker/heartbeat', OVER_1MIB_SIZE)).status).toBe(413);
  });

  it('accepts a POST body under 1 MiB on a JSON route (passes through to route logic)', async () => {
    // A normal-sized login attempt — wrong credentials, but NOT a 413.
    const payload = JSON.stringify({ email: 'nobody@example.com', password: 'wrong' });
    const res = await app.fetch(
      new Request('http://test/api/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-By': 'recycle-erp',
        },
        body: payload,
      }),
      testEnv,
    );
    expect(res.status).not.toBe(413);
  });
});
