-- Runs inside the restore transaction, right after prod's dump lands on dev.
--
-- Dev is a copy of prod for testing against real data, not a second way into
-- prod. A refresh token, an OAuth grant or a client secret copied across would
-- keep working against prod's own backend for as long as it is valid there:
-- everyone with dev database access could replay it. So every live
-- credential is cleared here. Password hashes stay, so people can still sign
-- in to dev with their own passwords — the trade-off chosen for this copy.
--
-- No CASCADE, on purpose: a new table with an FK onto one of these must be
-- decided on (scrub it too, or not), not silently emptied. Such an FK makes
-- the TRUNCATE fail, and tests/sync-scrub.test.ts fails with it in CI rather
-- than the nightly restore failing on dev.
--
-- Every name is schema-qualified because the dump this follows empties
-- search_path for the rest of the session; an unqualified table doesn't
-- resolve, and the whole restore rolls back.  The test runs it the same way.
TRUNCATE public.refresh_tokens, public.oauth_refresh_tokens,
         public.oauth_authorization_codes, public.oauth_pending_consent,
         public.login_attempts;
UPDATE public.oauth_clients SET secret_hash = NULL, revoked_at = COALESCE(revoked_at, NOW());

-- The restored copy says what it is, for sync.sh's target check: a database
-- marked anything but 'dev' is refused as a restore target whatever its
-- hostname. Prod carries no marker table, so the dump never brings one.
CREATE TABLE public.env_marker (name TEXT PRIMARY KEY);
INSERT INTO public.env_marker (name) VALUES ('dev');
-- Sealed values (lib/sealed.ts) are sealed under prod's keys, which dev
-- doesn't have — the Facebook account pool's logins under FB_POOL_KEY.
-- Blanked so dev holds neither the secrets nor blobs it can't open; the rows
-- themselves stay, so the rack still looks real. One blob left behind 500s
-- the page that reads it, so every *_enc column of every table is found here
-- rather than listed: a new one is cleared without an edit. A NOT NULL one gets
-- an empty string, which restores fine and opens as nothing on dev: a mirror
-- never unseals fleet_proxies.url_enc, the only such column so far.
DO $$
DECLARE c RECORD;
BEGIN
  FOR c IN
    SELECT cl.relname AS tbl, a.attname AS col, a.attnotnull AS required
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class cl ON cl.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = cl.relnamespace
    WHERE n.nspname = 'public' AND cl.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped
      AND a.attname ~ '_enc$'
  LOOP
    EXECUTE pg_catalog.format('UPDATE public.%I SET %I = %s WHERE %I IS NOT NULL',
                              c.tbl, c.col, CASE WHEN c.required THEN '''''' ELSE 'NULL' END, c.col);
  END LOOP;
END $$;

-- Prod's fleet arrives with the rest. A host token's hash would let whoever
-- holds that token talk to dev as the host, and a claim ticket is a live
-- credential; a slot's proxy URL is sealed but not named *_enc. The hashes are
-- replaced rather than cleared (the column is NOT NULL) with ones no token has.
UPDATE public.fleet_hosts SET token_hash = pg_catalog.md5(pg_catalog.gen_random_uuid()::text);
TRUNCATE public.fleet_claim_tickets;
UPDATE public.fleet_slots SET proxy_url = NULL WHERE proxy_url IS NOT NULL;

-- Prod's chat bridge devices: a token whose hash came across would let that
-- extension push to dev. Replaced like the host tokens. Dev's own approved
-- devices come back afterwards from keep-fleet.sql. Guarded because prod
-- gains the table only when its release reaches main.
DO $$
BEGIN
  IF pg_catalog.to_regclass('public.fb_chat_devices') IS NOT NULL THEN
    UPDATE public.fb_chat_devices SET token_hash = pg_catalog.md5(pg_catalog.gen_random_uuid()::text);
  END IF;
END $$;

-- AI provider keys pasted on Settings ▸ AI models are prod's paid API keys.
-- They are sealed too, but in a column named `sealed`, which the *_enc sweep
-- above doesn't match, and a key leaked from dev bills prod's accounts. Dev
-- runs on its own env keys. A pending tracker removal is about prod's
-- tracker, not dev's, so it goes too. Guarded like the device table:
-- prod gains these only when its release reaches main. Prod's marker that its
-- boot already imported env keys goes as well: left in place, it stops dev's
-- redeployed backend from importing dev's own, and dev has no AI key at all.
-- That import sees env_marker and pushes nothing to the tracker, whose URL on
-- dev may be prod's.
DO $$
BEGIN
  IF pg_catalog.to_regclass('public.ai_provider_keys') IS NOT NULL THEN
    TRUNCATE public.ai_provider_keys;
  END IF;
  IF pg_catalog.to_regclass('public.ai_provider_key_removals') IS NOT NULL THEN
    TRUNCATE public.ai_provider_key_removals;
  END IF;
END $$;
DELETE FROM public.workspace_settings WHERE key = 'ai_env_imported';

-- The buyer catalog's shareable link is stored in plain text, and its token
-- is valid against prod: anyone who can read dev's database could browse
-- prod's stock and post offers into prod's inbox. Dev mints its own link the
-- first time a manager asks for one.
DELETE FROM public.workspace_settings WHERE key = 'public_catalog';

-- The Reddit tracker's secrets pasted on Monitors ▸ Reddit: prod's
-- redditapis.com key, sealed under prod's FB_POOL_KEY. The *_enc sweep above
-- would only blank `value_enc` and leave a row the page reads as a saved key.
-- Guarded: prod gains the table only when its release reaches main.
DO $$
BEGIN
  IF pg_catalog.to_regclass('public.tracker_secrets') IS NOT NULL THEN
    TRUNCATE public.tracker_secrets;
  END IF;
END $$;

-- Prod's eBay seller account: its refresh token is sealed under prod's
-- EBAY_KEY, and a dev that could open it would publish to and read orders
-- from the live account. Dev connects its own (sandbox) account. The consent
-- states go too. Guarded: prod gains them only when the release reaches main.
DO $$
BEGIN
  IF pg_catalog.to_regclass('public.ebay_connection') IS NOT NULL THEN
    TRUNCATE public.ebay_connection, public.ebay_oauth_states;
  END IF;
END $$;

-- Prod's Telegram setup for the Facebook chat hub: the account session that
-- signs in as the owner, or the bot token. Its secrets are *_enc, so the
-- sweep above has blanked them already; this also clears the group ids and
-- the import marker, so dev starts as "not set up" rather than pointed at
-- prod's group. A second sign-in with prod's session gets it revoked for
-- both ERPs (2026-11-22). Guarded: prod gains the table only when its release
-- reaches main.
DO $$
BEGIN
  IF pg_catalog.to_regclass('public.fb_chat_telegram_settings') IS NOT NULL THEN
    UPDATE public.fb_chat_telegram_settings
       SET chat_id = NULL, lead_chat_id = NULL, user_ids = '', api_id = NULL,
           api_hash_enc = NULL, session_enc = NULL, session_last4 = NULL,
           bot_token_enc = NULL, bot_token_last4 = NULL,
           updated_by = NULL, updated_at = pg_catalog.now(), env_imported_at = NULL;
  END IF;
END $$;
