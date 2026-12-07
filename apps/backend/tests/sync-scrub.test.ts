import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resetDb, getTestDb } from './helpers/db';
import { loginAs, ALEX } from './helpers/auth';

// The nightly prod→dev copy runs this inside its restore transaction with
// ON_ERROR_STOP. Running it here against the fully migrated schema means a new
// FK onto a scrubbed table — which makes the TRUNCATE fail — fails CI, not the
// 04:00 restore on dev.  It runs after the dump, whose preamble empties
// search_path for the rest of the session, so it runs that way here too.
const scrub = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'deploy', 'railway-sync', 'scrub.sql'),
  'utf8',
);

describe('prod→dev sync scrub', () => {
  beforeEach(async () => { await resetDb(); });

  it('clears every live credential and keeps the users', async () => {
    const sql = getTestDb();
    await loginAs(ALEX);
    const { createOAuthClient } = await import('../src/oauth/clients');
    await createOAuthClient(sql, {
      name: 'scraper', redirectUris: [], grantTypes: ['client_credentials'],
      scopes: ['market:read'], createdBy: null, public: false,
    });
    const users = (await sql<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM users`)[0].n;
    // Read from the schema, not listed by hand: token_enc was added after the
    // scrub was first written, slipped past it, and 500'd the pool on dev.
    const sealed = (await sql<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'fb_pool_accounts' AND column_name ~ '_enc$'
      ORDER BY column_name`).map((r) => r.column_name);
    expect(sealed).toEqual(expect.arrayContaining(['password_enc', 'totp_enc', 'email_password_enc', 'cookie_enc', 'token_enc']));
    await sql`
      INSERT INTO fb_pool_accounts ${sql({
        uid: '61556203481174', cookie_uid: '61556203481174', batch: 'Batch',
        ...Object.fromEntries(sealed.map((col) => [col, 'v1.a.b.c'])),
      })}`;

    // A sealed column the scrub has never heard of, on a table of its own.
    await sql`CREATE TABLE public.scrub_probe (id INT PRIMARY KEY, secret_enc TEXT, label TEXT)`;
    await sql`INSERT INTO public.scrub_probe VALUES (1, 'v1.a.b.c', 'kept')`;
    await sql`CREATE TABLE public.scrub_probe_required (id INT PRIMARY KEY, secret_enc TEXT NOT NULL)`;
    await sql`INSERT INTO public.scrub_probe_required VALUES (1, 'v1.a.b.c')`;

    await sql.begin(async (tx) => {
      await tx`SELECT pg_catalog.set_config('search_path', '', true)`;
      await tx.unsafe(scrub);
    });
    expect(await sql`SELECT secret_enc, label FROM scrub_probe`).toEqual([{ secret_enc: null, label: 'kept' }]);
    expect(await sql`SELECT secret_enc FROM scrub_probe_required`).toEqual([{ secret_enc: '' }]);

    const [left] = await sql<Record<string, number>[]>`
      SELECT
        (SELECT COUNT(*)::int FROM refresh_tokens) AS refresh,
        (SELECT COUNT(*)::int FROM oauth_refresh_tokens) AS oauth_refresh,
        (SELECT COUNT(*)::int FROM oauth_authorization_codes) AS codes,
        (SELECT COUNT(*)::int FROM oauth_pending_consent) AS pending,
        (SELECT COUNT(*)::int FROM login_attempts) AS attempts,
        (SELECT COUNT(*)::int FROM oauth_clients WHERE secret_hash IS NOT NULL OR revoked_at IS NULL) AS live_clients
    `;
    expect(left).toEqual({ refresh: 0, oauth_refresh: 0, codes: 0, pending: 0, attempts: 0, live_clients: 0 });
    expect((await sql<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM users`)[0].n).toBe(users);
    // The pool's rows survive the copy; their sealed logins do not.
    expect(await sql`SELECT ${sql(['uid', 'cookie_uid', ...sealed])} FROM fb_pool_accounts`).toEqual([{
      uid: '61556203481174', cookie_uid: '61556203481174',
      ...Object.fromEntries(sealed.map((col) => [col, null])),
    }]);
  });

  it('leaves prod\'s fleet readable but no host token, ticket or proxy login usable', async () => {
    const sql = getTestDb();
    await sql`INSERT INTO fleet_hosts (host_id, token_hash, capacity, authoritative) VALUES ('lab', 'hash-of-a-live-token', 2, TRUE)`;
    await sql`INSERT INTO fleet_claim_tickets (token_hash, host_id, worker_id, expires_at)
              VALUES ('hash-of-a-ticket', 'lab', 'lab-1', NOW() + interval '5 minutes')`;
    const [a] = await sql<{ no: number }[]>`
      INSERT INTO fb_pool_accounts (uid, batch, status) VALUES ('61556203481175', 'Batch', 'fleet') RETURNING no`;
    await sql`INSERT INTO fleet_slots (account_no, worker_id, host_id, epoch, proxy_url)
              VALUES (${a.no}, 'lab-1', 'lab', 4, 'v1.a.b.c')`;
    await sql`INSERT INTO fleet_proxies (label, url_enc, host, port, timezone)
              VALUES ('NJ1', 'v1.a.b.c', 'isp.example', 10018, 'America/New_York')`;

    await sql.begin(async (tx) => {
      await tx`SELECT pg_catalog.set_config('search_path', '', true)`;
      await tx.unsafe(scrub);
    });

    const [host] = await sql<{ token_hash: string; capacity: number }[]>`SELECT token_hash, capacity FROM fleet_hosts`;
    expect(host.capacity).toBe(2);
    expect(host.token_hash).not.toBe('hash-of-a-live-token');
    expect((await sql`SELECT 1 FROM fleet_claim_tickets`).length).toBe(0);
    expect(await sql`SELECT worker_id, epoch, proxy_url FROM fleet_slots`).toEqual([{ worker_id: 'lab-1', epoch: 4, proxy_url: null }]);
    expect(await sql`SELECT label, url_enc, host, port, timezone FROM fleet_proxies`).toEqual([
      { label: 'NJ1', url_enc: '', host: 'isp.example', port: 10018, timezone: 'America/New_York' },
    ]);
  });
  it('leaves no chat bridge device token usable, and runs where prod has no device table yet', async () => {
    const sql = getTestDb();
    await sql`INSERT INTO fb_chat_devices (id, token_hash, code, status) VALUES ('aaaaaaaaaaaaaaaaaa', 'hash-of-a-device', 'K7QD-M2XP', 'approved')`;
    const run = () => sql.begin(async (tx) => {
      await tx`SELECT pg_catalog.set_config('search_path', '', true)`;
      await tx.unsafe(scrub);
    });
    await run();
    const [d] = await sql<{ token_hash: string }[]>`SELECT token_hash FROM fb_chat_devices`;
    expect(d!.token_hash).not.toBe('hash-of-a-device');

    await sql`DROP TABLE env_marker`;
    await sql`DROP TABLE fb_chat_devices`;
    await run();
  });

  it('empties the pasted AI provider keys, and runs where prod has no key table yet', async () => {
    const sql = getTestDb();
    await sql`INSERT INTO ai_provider_keys (provider, sealed, last4, tracker_synced) VALUES ('anthropic', 'v1.a.b.c', 'abcd', TRUE)`;
    await sql`INSERT INTO ai_provider_key_removals (provider) VALUES ('openai')`;
    const run = () => sql.begin(async (tx) => {
      await tx`SELECT pg_catalog.set_config('search_path', '', true)`;
      await tx.unsafe(scrub);
    });
    await run();
    expect(await sql`SELECT 1 FROM ai_provider_keys`).toHaveLength(0);
    expect(await sql`SELECT 1 FROM ai_provider_key_removals`).toHaveLength(0);

    await sql`DROP TABLE env_marker`;
    await sql`DROP TABLE ai_provider_keys`;
    await sql`DROP TABLE ai_provider_key_removals`;
    await run();
  });

  it('forgets prod’s catalog link and AI import marker, and keeps the other settings', async () => {
    const sql = getTestDb();
    await sql`
      INSERT INTO workspace_settings (key, value) VALUES
        ('public_catalog', ${sql.json({ enabled: true, token: 'prodtok' })}),
        ('ai_env_imported', ${sql.json({ providers: ['anthropic'], model: true, at: '2026-11-01T00:00:00Z' })}),
        ('scrub_probe_kept', ${sql.json({ on: true })})
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    await sql.begin(async (tx) => {
      await tx`SELECT pg_catalog.set_config('search_path', '', true)`;
      await tx.unsafe(scrub);
    });
    const keys = (await sql<{ key: string }[]>`
      SELECT key FROM workspace_settings WHERE key IN ('public_catalog', 'ai_env_imported', 'scrub_probe_kept')`)
      .map((r) => r.key);
    expect(keys).toEqual(['scrub_probe_kept']);

    // Dev's next boot imports its own env keys again, and its first ask mints a new link.
    const { getOrCreateCatalogLink } = await import('../src/lib/catalogLink');
    expect((await getOrCreateCatalogLink(sql)).token).not.toBe('prodtok');
  });

  it('empties the Reddit tracker’s secrets, and runs where prod has no such table yet', async () => {
    const sql = getTestDb();
    await sql`INSERT INTO tracker_secrets (name, value_enc, last4, tracker_synced) VALUES ('redditapis_key', 'v1.a.b.c', 'abcd', TRUE)`;
    const run = () => sql.begin(async (tx) => {
      await tx`SELECT pg_catalog.set_config('search_path', '', true)`;
      await tx.unsafe(scrub);
    });
    await run();
    expect(await sql`SELECT 1 FROM tracker_secrets`).toHaveLength(0);

    await sql`DROP TABLE env_marker`;
    await sql`DROP TABLE tracker_secrets`;
    await run();
  });

  it('forgets prod’s eBay account, and runs where prod has no eBay tables yet', async () => {
    const sql = getTestDb();
    const [{ id: userId }] = await sql<{ id: string }[]>`SELECT id FROM users LIMIT 1`;
    await sql`
      INSERT INTO ebay_connection (id, environment, refresh_token_sealed, refresh_token_expires_at)
      VALUES (1, 'production', 'v1.a.b.c', NOW() + INTERVAL '1 year')`;
    await sql`INSERT INTO ebay_oauth_states (state_hash, user_id, expires_at) VALUES ('h', ${userId}, NOW())`;
    const run = () => sql.begin(async (tx) => {
      await tx`SELECT pg_catalog.set_config('search_path', '', true)`;
      await tx.unsafe(scrub);
    });
    await run();
    expect(await sql`SELECT 1 FROM ebay_connection`).toHaveLength(0);
    expect(await sql`SELECT 1 FROM ebay_oauth_states`).toHaveLength(0);

    await sql`DROP TABLE env_marker`;
    await sql`DROP TABLE ebay_connection`;
    await sql`DROP TABLE ebay_oauth_states`;
    await run();
  });

  it('resets the chat hub’s Telegram setup, and runs where prod has no such table yet', async () => {
    const sql = getTestDb();
    await sql`
      UPDATE fb_chat_telegram_settings SET
        chat_id = '-1001234567', lead_chat_id = '-1007654321', user_ids = '7,9', api_id = 123,
        api_hash_enc = 'v1.a.b.c', session_enc = 'v1.a.b.c', session_last4 = 'wxyz',
        bot_token_enc = 'v1.a.b.c', bot_token_last4 = 'abcd', env_imported_at = NOW()`;
    const run = () => sql.begin(async (tx) => {
      await tx`SELECT pg_catalog.set_config('search_path', '', true)`;
      await tx.unsafe(scrub);
    });
    await run();
    const [row] = await sql`
      SELECT chat_id, lead_chat_id, user_ids, api_id, api_hash_enc, session_enc, session_last4,
             bot_token_enc, bot_token_last4, env_imported_at
        FROM fb_chat_telegram_settings`;
    expect(row).toEqual({
      chat_id: null, lead_chat_id: null, user_ids: '', api_id: null, api_hash_enc: null, session_enc: null,
      session_last4: null, bot_token_enc: null, bot_token_last4: null, env_imported_at: null,
    });

    await sql`DROP TABLE env_marker`;
    await sql`DROP TABLE fb_chat_telegram_settings`;
    await run();
  });
});
