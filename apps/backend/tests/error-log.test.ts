import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  appendErrorRecord, redactSensitiveHref, redactSensitivePath, _resetForTests,
} from '../src/lib/error-log';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'errlog-'));
  _resetForTests();
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('appendErrorRecord', () => {
  it('appends a JSON line to errors.jsonl', async () => {
    await appendErrorRecord(dir, {
      ts: '2026-05-25T00:00:00.000Z',
      requestId: 'req-1',
      method: 'GET',
      path: '/api/orders/1',
      message: 'boom',
    });

    const body = readFileSync(join(dir, 'errors.jsonl'), 'utf8');
    expect(body.endsWith('\n')).toBe(true);
    const lines = body.trim().split('\n');
    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0]);
    expect(parsed).toMatchObject({
      ts: '2026-05-25T00:00:00.000Z',
      requestId: 'req-1',
      method: 'GET',
      path: '/api/orders/1',
      message: 'boom',
    });
  });

  it('appends multiple records as separate lines', async () => {
    await appendErrorRecord(dir, { ts: 't1', requestId: 'a', method: 'GET', path: '/x', message: 'm1' });
    await appendErrorRecord(dir, { ts: 't2', requestId: 'b', method: 'POST', path: '/y', message: 'm2' });

    const lines = readFileSync(join(dir, 'errors.jsonl'), 'utf8').trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0]).requestId).toBe('a');
    expect(JSON.parse(lines[1]).requestId).toBe('b');
  });

  it('creates the directory if missing', async () => {
    const nested = join(dir, 'sub', 'errors');
    await appendErrorRecord(nested, { ts: 't', requestId: 'r', method: 'GET', path: '/x', message: 'm' });
    expect(statSync(join(nested, 'errors.jsonl')).isFile()).toBe(true);
  });

  it('rotates when errors.jsonl reaches maxBytes', async () => {
    // Pre-fill the live file to the cap so the next append triggers rotation.
    const live = join(dir, 'errors.jsonl');
    writeFileSync(live, 'x'.repeat(1000));

    await appendErrorRecord(dir, { ts: 't', requestId: 'r', method: 'GET', path: '/x', message: 'm' }, {
      maxBytes: 1000,
      maxFiles: 5,
    });

    const files = readdirSync(dir).sort();
    expect(files).toContain('errors.jsonl');
    const rotated = files.filter((f) => f.startsWith('errors-') && f.endsWith('.jsonl'));
    expect(rotated).toHaveLength(1);
    // Fresh live file has exactly the one new record.
    const liveLines = readFileSync(live, 'utf8').trim().split('\n');
    expect(liveLines).toHaveLength(1);
    expect(JSON.parse(liveLines[0]).requestId).toBe('r');
  });

  // Archive names carried seconds only: a second rotation in the same second
  // renamed onto the first archive and its records were gone.
  it('keeps every archive when several rotations land in one second', async () => {
    const live = join(dir, 'errors.jsonl');
    for (let i = 0; i < 3; i++) {
      writeFileSync(live, `{"requestId":"old${i}"}\n` + 'x'.repeat(1000));
      await appendErrorRecord(dir, { ts: 't', requestId: `r${i}`, method: 'GET', path: '/x', message: 'm' }, {
        maxBytes: 1000, maxFiles: 10,
      });
    }
    const rotated = readdirSync(dir).filter((f) => f.startsWith('errors-')).sort();
    expect(rotated).toHaveLength(3);
    const kept = rotated.map((f) => readFileSync(join(dir, f), 'utf8').split('\n')[0]);
    expect(kept).toEqual(['{"requestId":"old0"}', '{"requestId":"old1"}', '{"requestId":"old2"}']);
  });

  it('prunes oldest rotated files beyond maxFiles', async () => {
    // Seed 3 rotated files with mtimes 3s/2s/1s ago.
    const now = Date.now();
    const old = [
      'errors-20260101-000000.jsonl',
      'errors-20260102-000000.jsonl',
      'errors-20260103-000000.jsonl',
    ];
    for (let i = 0; i < old.length; i++) {
      const p = join(dir, old[i]);
      writeFileSync(p, 'old\n');
      // Stagger mtimes so prune order is unambiguous.
      const { utimesSync } = await import('node:fs');
      const t = (now - (old.length - i) * 1000) / 1000;
      utimesSync(p, t, t);
    }
    // Fill live so next append rotates.
    writeFileSync(join(dir, 'errors.jsonl'), 'x'.repeat(1000));

    await appendErrorRecord(dir, { ts: 't', requestId: 'r', method: 'GET', path: '/x', message: 'm' }, {
      maxBytes: 1000,
      maxFiles: 2, // keep only 2 rotated; we'll have 4 after rotation, so prune 2
    });

    const rotated = readdirSync(dir).filter((f) => f.startsWith('errors-')).sort();
    expect(rotated).toHaveLength(2);
    // Oldest two should be gone.
    expect(rotated).not.toContain('errors-20260101-000000.jsonl');
    expect(rotated).not.toContain('errors-20260102-000000.jsonl');
  });

  it('serializes concurrent appends without interleaving', async () => {
    const writes = Array.from({ length: 20 }, (_, i) =>
      appendErrorRecord(dir, {
        ts: `t${i}`,
        requestId: `r${i}`,
        method: 'GET',
        path: '/x',
        message: 'a'.repeat(200),
      }),
    );
    await Promise.all(writes);

    const lines = readFileSync(join(dir, 'errors.jsonl'), 'utf8').trim().split('\n');
    expect(lines).toHaveLength(20);
    // Every line must parse — interleaved bytes would break JSON.
    for (const line of lines) {
      expect(() => JSON.parse(line)).not.toThrow();
    }
  });

  it('swallows write failures without throwing', async () => {
    // Point at a path that cannot be created (a file in the way).
    const blocker = join(dir, 'blocker');
    writeFileSync(blocker, 'i am a file');
    const bad = join(blocker, 'nested');

    await expect(
      appendErrorRecord(bad, { ts: 't', requestId: 'r', method: 'GET', path: '/x', message: 'm' }),
    ).resolves.toBeUndefined();
  });
});

// A token that reaches this sink is replayable: the sink is durable, rotates
// slowly, and is read by whoever is debugging — which is not the same set of
// people the token was issued to.
describe('redactSensitivePath', () => {
  it('redacts the three token-carrying public routes', () => {
    expect(redactSensitivePath('/api/public/vendor/SEKRIT/catalog'))
      .toBe('/api/public/vendor/<redacted>/catalog');
    expect(redactSensitivePath('/api/public/shippo/SEKRIT'))
      .toBe('/api/public/shippo/<redacted>');
    // shipping was missing from the alternation while its own route header said
    // "the token in the URL is the credential" — every seller-fill request put
    // its credential in stdout.
    expect(redactSensitivePath('/api/public/shipping/SEKRIT'))
      .toBe('/api/public/shipping/<redacted>');
  });

  it('redacts the buyer catalog token on every catalog route', () => {
    expect(redactSensitivePath('/api/public/catalog/SEKRIT')).toBe('/api/public/catalog/<redacted>');
    expect(redactSensitivePath('/api/public/catalog/SEKRIT/photos/p1'))
      .toBe('/api/public/catalog/<redacted>/photos/p1');
    expect(redactSensitivePath('/api/public/catalog/SEKRIT/offer')).toBe('/api/public/catalog/<redacted>/offer');
  });

  it('leaves ordinary paths alone', () => {
    expect(redactSensitivePath('/api/orders/PO-1042')).toBe('/api/orders/PO-1042');
  });
});

describe('redactSensitiveHref', () => {
  it('redacts the SPA portal tokens, which live in the path', () => {
    expect(redactSensitiveHref('https://x.com/v/VTOKEN'))
      .toBe('https://x.com/v/<redacted>');
    expect(redactSensitiveHref('https://x.com/s/STOKEN'))
      .toBe('https://x.com/s/<redacted>');
    expect(redactSensitiveHref('https://x.com/shop/SHOPTOKEN/cart'))
      .toBe('https://x.com/shop/<redacted>/cart');
    expect(redactSensitiveHref('/shop/SHOPTOKEN')).toBe('/shop/<redacted>');
    expect(redactSensitiveHref('https://x.com/api/public/catalog/SHOPTOKEN/photos/p1?w=320'))
      .toBe('https://x.com/api/public/catalog/<redacted>/photos/p1?w=320');
  });

  // The SPA is hash-routed, so the fragment is the only part that says what the
  // user was actually looking at. A redactor that drops it removes the reason
  // the field is collected.
  it('preserves the hash route', () => {
    expect(redactSensitiveHref('https://x.com/#/orders/PO-1042'))
      .toBe('https://x.com/#/orders/PO-1042');
    expect(redactSensitiveHref('https://x.com/v/VTOKEN#/bids/7'))
      .toBe('https://x.com/v/<redacted>#/bids/7');
  });

  // new URL() throws on these, so anything that parsed first would fall through
  // to a fallback and leak the path-carried token.
  it('redacts relative and malformed hrefs rather than passing them through', () => {
    expect(redactSensitiveHref('/v/VTOKEN')).toBe('/v/<redacted>');
    expect(redactSensitiveHref('not a url at all /s/STOKEN'))
      .toBe('not a url at all /s/<redacted>');
  });

  it('redacts sensitive query keys, including inside the fragment', () => {
    expect(redactSensitiveHref('https://x.com/login?token=SEKRIT'))
      .toBe('https://x.com/login?token=<redacted>');
    expect(redactSensitiveHref('https://x.com/#/cb?access_token=SEKRIT&keep=1'))
      .toBe('https://x.com/#/cb?access_token=<redacted>&keep=1');
  });

  it('does not redact a key that merely starts with a sensitive one', () => {
    expect(redactSensitiveHref('https://x.com/?attempts=3&rating=5'))
      .toBe('https://x.com/?attempts=3&rating=5');
  });

  it('leaves an ordinary href intact', () => {
    expect(redactSensitiveHref('https://x.com/#/inventory?cat=RAM'))
      .toBe('https://x.com/#/inventory?cat=RAM');
  });
});
