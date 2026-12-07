import { describe, it, expect, beforeEach, vi } from 'vitest';
import { resetDb, getTestDb } from './helpers/db';
import {
  catalogTokenValid, getOrCreateCatalogLink, rotateCatalogLink, setCatalogLinkEnabled,
} from '../src/lib/catalogLink';

// Every read of the link can be held for a moment, so two changes both read
// before either writes: the interleaving that used to lose one of them.
const { slow } = vi.hoisted(() => ({ slow: { ms: 0 } }));
vi.mock('../src/lib/settings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/settings')>();
  return {
    ...actual,
    getWorkspaceSetting: async (...args: Parameters<typeof actual.getWorkspaceSetting>) => {
      const v = await actual.getWorkspaceSetting(...args);
      if (slow.ms && args[1] === 'public_catalog') await new Promise((r) => setTimeout(r, slow.ms));
      return v;
    },
  };
});

const stored = async () => (await getTestDb()<{ value: { enabled: boolean; token: string } }[]>`
  SELECT value FROM workspace_settings WHERE key = 'public_catalog'`)[0]?.value;

describe('the catalog link under concurrent changes', () => {
  beforeEach(async () => { await resetDb(); slow.ms = 0; });

  it('keeps both a Turn off and a New link made at the same time', async () => {
    const sql = getTestDb();
    const first = await getOrCreateCatalogLink(sql);
    slow.ms = 50;
    await Promise.all([setCatalogLinkEnabled(sql, false), rotateCatalogLink(sql)]);
    const now = await stored();
    expect(now.enabled).toBe(false);
    expect(now.token).not.toBe(first.token);
    slow.ms = 0;
    // Turning it back on never revives the token the new link replaced.
    await setCatalogLinkEnabled(sql, true);
    expect(await catalogTokenValid(sql, first.token)).toBe(false);
    expect(await catalogTokenValid(sql, now.token)).toBe(true);
  });

  it('hands two first asks the same token', async () => {
    const sql = getTestDb();
    slow.ms = 50;
    const [a, b] = await Promise.all([getOrCreateCatalogLink(sql), getOrCreateCatalogLink(sql)]);
    expect(a.token).toBe(b.token);
    expect((await stored()).token).toBe(a.token);
  });

  it('replaces a stored value that is not a link', async () => {
    const sql = getTestDb();
    await sql`INSERT INTO workspace_settings (key, value) VALUES ('public_catalog', '"junk"'::jsonb)`;
    const link = await getOrCreateCatalogLink(sql);
    expect(link.enabled).toBe(true);
    expect(await stored()).toEqual(link);
    const off = await setCatalogLinkEnabled(sql, false);
    expect(off).toEqual({ enabled: false, token: link.token });
  });
});
