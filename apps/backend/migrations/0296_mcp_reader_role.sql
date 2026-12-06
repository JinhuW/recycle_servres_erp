-- 0296: mcp_reader, the login the erp:sql MCP tools (src/mcp/tools/sql.ts) run
-- a manager's ad-hoc query as. The app opens its own small pool that logs in
-- as mcp_reader and runs each query in a READ ONLY transaction, so the query
-- can read only the tables and columns granted here. It logs in itself rather
-- than SET ROLE from the app's user: that user is a superuser, and a query
-- could set_config('role', ...) straight back to it.
--
-- The role: LOGIN, no superuser, CREATEDB, CREATEROLE, REPLICATION or
-- BYPASSRLS, at most 5 connections (the app's pool holds 2; two instances
-- overlap in a deploy), and read-only with a 10 s statement timeout by
-- default. No password here: the app derives one from JWT_SECRET and sets it
-- as a SCRAM verifier with ALTER ROLE before its first query.
--
-- Everything lives in mcp_reader_grants(), which this migration calls once.
-- The nightly dev sync restores prod with pg_dump --no-privileges, which drops
-- these grants on dev while schema_migrations still says 0296 ran. Calling
-- SELECT mcp_reader_grants() after a restore puts them back. A later change
-- to the list is a new migration with CREATE OR REPLACE FUNCTION and a call.
--
-- The function never fails the migration on missing privileges: a database
-- user without CREATEROLE, or one that can't grant, gets a NOTICE, boot goes
-- on, and the tools answer "the read-only role is not set up on this database".
-- Only privilege errors and the races of two databases in one cluster making
-- or altering the role at once (parallel test workers) are caught. Any other error, such
-- as a misspelt table, fails the migration in the tests first.
--
-- The grants are an allowlist. The function first revokes everything the role
-- holds in public (which also removes column grants), then grants the list,
-- so it always converges on exactly this list. There are no default
-- privileges: a new table stays hidden until it is added here.
--
-- Table by table, against docs/DATABASE.md (as of 0294):
--
-- Whole table granted (business data a manager already sees in the UI):
--   POs: orders, order_lines, order_events, order_status_meta,
--     order_line_checks, order_check_extras, po_ai_findings,
--     part_number_lookups, inventory_events, transfer_orders
--   Suppliers / web enquiries: suppliers, supplier_notes,
--     web_submission_messages
--   Catalog: categories, item_types, catalog_options, warehouses, price_sources
--   Customers / sell orders: customers, sell_orders, sell_order_lines,
--     sell_order_events, sell_order_statuses, sell_order_status_meta,
--     sell_order_packs, sell_order_signoffs
--   After-sales / eBay: after_sales_cases, after_sales_case_lines,
--     after_sales_case_events, ebay_listings, ebay_sales, ebay_listing_events
--   Accounting / banking / FX: accounting_entries, accounting_entry_events,
--     bank_accounts (no credentials; sync_cursor is a timestamp watermark),
--     bank_ignore_rules, bank_transfer_counterparties, internal_transactions,
--     fx_rates
--   Market: ref_prices, ref_price_events, wechat_market_days,
--     wechat_market_groups, wechat_market_rows, wechat_market_points,
--     wechat_market_reruns, wechat_market_warning_acks,
--     wechat_market_heartbeats
--   Facebook selling: fb_ads, fb_ad_placements, fb_photo_pools, fb_threads,
--     fb_messages, fb_thread_events, fb_agent_profiles, fb_agent_runs,
--     fb_agent_eval_cases, fb_agent_eval_runs
--   Facebook chat hub: fb_chat_accounts, fb_chat_buyers, fb_chat_threads,
--     fb_chat_messages, fb_chat_events
--   Facebook pool / fleet, no credential in them: fb_pool_events (detail names
--     a secret field, never its value), fleet_cities, fleet_items,
--     fleet_tasks, fleet_task_attempts, fleet_task_events,
--     fleet_worker_state_events, fleet_minutes (view)
--   Leads / actions: reddit_leads, reddit_lead_buyers, reddit_lead_trades,
--     reddit_lead_events, action_items, action_item_events, notifications
--
-- Column list (the table holds a secret or a credential):
--   users: no password_hash, tokens_valid_after, credential_version
--     (session-revocation state) or preferences (UI state).
--   bank_transactions: no raw (the provider's full record, account details).
--   web_submissions: no ip, ip_key, user_agent (sender tracking) or honeypot.
--   shipments: no seller_token (the seller's self-fill link) and no label
--     file (label_storage_key, label_delivery_url).
--   packages: no payment screenshot (payment_screenshot_key / _url).
--   po_ai_reviews: no lines_hash (no *_hash column anywhere).
--   fb_pool_accounts: status and holder only. Never password_enc, totp_enc,
--     email_password_enc, cookie_enc, cookie_view_enc, token_enc, the login
--     email and recovery_email, cookie_uid, note (free text, may hold a
--     login), or the anti-detect profile (cloak_*, profile_*).
--   fleet_hosts: no token_hash and no report (the agent's raw container list).
--   fb_worker_accounts: no proxy_url or exit_ip.
--   fleet_slots: no proxy_url (sealed scheme://user:pass@host:port).
--   fleet_workers: no vnc_port.
--   fleet_pilot_enrollments: no seed (cloak fingerprint seed) or exit_ip.
--
-- Never granted:
--   Sign-in and connectors: refresh_tokens, login_attempts, oauth_clients,
--     oauth_authorization_codes, oauth_refresh_tokens, oauth_pending_consent.
--   Keys and secrets: ai_provider_keys, ai_provider_key_removals,
--     tracker_secrets, ebay_app_keys, ebay_connection (sealed refresh token),
--     ebay_oauth_states, fb_chat_telegram_settings (sealed Telegram session
--     and bot token), fb_chat_telegram_state (session state),
--     fb_chat_devices (token_hash, pairing code), fleet_claim_tickets (token
--     hashes).
--   Settings (never exposed over MCP): workspace_settings (holds the public
--     catalog token), fleet_settings, wechat_market_settings, fb_chat_config,
--     fb_chat_config_fields, fb_seller_settings, fb_seller_settings_history.
--   Files and media: order_line_photos, order_status_attachments,
--     sell_order_attachments, sell_order_status_attachments,
--     accounting_entry_attachments, web_submission_photos, label_scans,
--     fb_chat_media, fb_photos.
--   Proxies and exit IPs (no business question needs them, and a query's rows
--     go to the AI provider): fb_proxies, fb_ip_accounts, fb_ip_resets,
--     fleet_proxies, fleet_proxy_checks, fleet_proxy_exit_changes,
--     fleet_proxy_rounds.
--   Plumbing: schema_migrations, id_counters, mail_sync_state,
--     public_form_reservations (sender rate-limit keys),
--     supplier_suggestion_dismissals (UI state).

CREATE OR REPLACE FUNCTION mcp_reader_grants() RETURNS void
LANGUAGE plpgsql AS $fn$
BEGIN
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mcp_reader') THEN
      CREATE ROLE mcp_reader LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
        NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 5;
    END IF;
  EXCEPTION
    -- Another database in the same cluster created it a moment ago.
    WHEN duplicate_object OR unique_violation THEN NULL;
    WHEN insufficient_privilege THEN
      RAISE NOTICE 'mcp_reader: % cannot create roles, so erp:sql stays off (%)', current_user, SQLERRM;
      RETURN;
  END;

  -- Bring a role made before (NOLOGIN in an early draft) or by hand to the
  -- same attributes and defaults. Each ALTER runs only when something
  -- differs: the role row is shared by every database in the cluster, and two
  -- of them altering it at once fail with "tuple concurrently updated".
  BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mcp_reader'
                AND NOT (rolcanlogin AND NOT rolsuper AND NOT rolcreatedb
                         AND NOT rolcreaterole AND NOT rolreplication
                         AND NOT rolbypassrls AND rolconnlimit = 5)) THEN
      ALTER ROLE mcp_reader LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
        NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 5;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mcp_reader'
                    AND rolconfig @> ARRAY['default_transaction_read_only=on']) THEN
      ALTER ROLE mcp_reader SET default_transaction_read_only = on;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mcp_reader'
                    AND rolconfig @> ARRAY['statement_timeout=10s']) THEN
      ALTER ROLE mcp_reader SET statement_timeout = '10s';
    END IF;
  EXCEPTION
    WHEN insufficient_privilege THEN
      RAISE NOTICE 'mcp_reader: % cannot alter the role (%)', current_user, SQLERRM;
    -- XX000 "tuple concurrently updated": another database did the same.
    WHEN internal_error THEN
      RAISE NOTICE 'mcp_reader: the role changed under us (%)', SQLERRM;
  END;

  BEGIN
    REVOKE ALL ON ALL TABLES IN SCHEMA public FROM mcp_reader;
    GRANT USAGE ON SCHEMA public TO mcp_reader;

    GRANT SELECT ON TABLE
      orders, order_lines, order_events, order_status_meta, order_line_checks,
      order_check_extras, po_ai_findings, part_number_lookups, inventory_events,
      transfer_orders,
      suppliers, supplier_notes, web_submission_messages,
      categories, item_types, catalog_options, warehouses, price_sources,
      customers, sell_orders, sell_order_lines, sell_order_events,
      sell_order_statuses, sell_order_status_meta, sell_order_packs,
      sell_order_signoffs,
      after_sales_cases, after_sales_case_lines, after_sales_case_events,
      ebay_listings, ebay_sales, ebay_listing_events,
      accounting_entries, accounting_entry_events, bank_accounts,
      bank_ignore_rules, bank_transfer_counterparties, internal_transactions,
      fx_rates,
      ref_prices, ref_price_events, wechat_market_days, wechat_market_groups,
      wechat_market_rows, wechat_market_points, wechat_market_reruns,
      wechat_market_warning_acks, wechat_market_heartbeats,
      fb_ads, fb_ad_placements, fb_photo_pools, fb_threads, fb_messages,
      fb_thread_events, fb_agent_profiles, fb_agent_runs, fb_agent_eval_cases,
      fb_agent_eval_runs,
      fb_chat_accounts, fb_chat_buyers, fb_chat_threads, fb_chat_messages,
      fb_chat_events,
      fb_pool_events, fleet_cities, fleet_items, fleet_tasks,
      fleet_task_attempts, fleet_task_events, fleet_worker_state_events,
      fleet_minutes,
      reddit_leads, reddit_lead_buyers, reddit_lead_trades, reddit_lead_events,
      action_items, action_item_events, notifications
    TO mcp_reader;

    GRANT SELECT (id, email, name, initials, role, team, language, created_at,
      phone, title, active, last_seen_at, default_warehouse_id)
      ON users TO mcp_reader;

    GRANT SELECT (id, source, external_id, account_id, posted_at, amount,
      currency, counterparty, description, paypal_txn_id, pair_id, no_auto_pair,
      order_id, sell_order_id, link_kind, link_auto, linked_by, linked_at,
      no_auto_link, ignored, created_at, category, category_manual,
      internal_txn_id, assignee_id, assigned_by, assigned_at, dispute,
      settle_status, note, note_by, note_at, ignore_rule_id, no_auto_ignore)
      ON bank_transactions TO mcp_reader;

    GRANT SELECT (id, site, kind, status, name, company, email, phone, notes,
      source, payload, order_id, customer_id, staff_note, handled_by,
      created_at, updated_at, purge_claimed_at)
      ON web_submissions TO mcp_reader;

    GRANT SELECT (id, order_id, status, from_name, from_phone, from_street1,
      from_street2, from_city, from_state, from_zip, from_country, to_name,
      to_phone, to_street1, to_street2, to_city, to_state, to_zip, to_country,
      weight_oz, length_in, width_in, height_in, carrier, service, rate_amount,
      rate_currency, delivery_days, provider, provider_rate_id,
      provider_shipment_id, tracking_number, tracking_url, label_cost,
      fees_applied, tracking_status, tracking_eta, last_tracked_at, created_by,
      created_at, quotes)
      ON shipments TO mcp_reader;

    GRANT SELECT (id, tracking_number, carrier, status, tracking_status,
      tracking_eta, last_tracked_at, seller_name, note, order_id, created_by,
      created_at, paypal_txn_id, source, tracking_registered_at,
      tracking_status_at, tracking_claimed_at)
      ON packages TO mcp_reader;

    GRANT SELECT (id, order_id, trigger, status, requested_by, model, attempts,
      prompt_tokens, completion_tokens, cost_usd, error, created_at, started_at,
      finished_at)
      ON po_ai_reviews TO mcp_reader;

    GRANT SELECT (no, uid, status, holder_user_id, holder_name, held_since,
      added_at, cookie_at, cookie_by, batch, created_by, updated_at,
      alive_checked_at, browser_engine)
      ON fb_pool_accounts TO mcp_reader;

    GRANT SELECT (host_id, capacity, authoritative, version, last_seen_at,
      created_at, agent_instance, agent_daemon, agent_seen_at)
      ON fleet_hosts TO mcp_reader;

    GRANT SELECT (id, worker_id, account_no, uid, proxy_known, started_at,
      ended_at, outcome)
      ON fb_worker_accounts TO mcp_reader;

    GRANT SELECT (account_no, worker_id, host_id, last_host_id, epoch,
      lease_expires_at, device, home_cities, quarantined_until, note, claim_id,
      handoff_epoch, quarantine_reset_at, quarantine_evidence, reserved_until,
      proxy_id, role, agent_on, agent_profile_id, rest_until)
      ON fleet_slots TO mcp_reader;

    GRANT SELECT (worker_id, host_id, account_no, epoch, state, version,
      last_heartbeat_at, detail, relogin_id, relogin_requested_at,
      relogin_requested_by, relogin_delivered_at, resume_id,
      resume_requested_at, resume_requested_by, resume_delivered_at,
      state_since, auto_resumes, created_at)
      ON fleet_workers TO mcp_reader;

    GRANT SELECT (account_no, uid, batch, pilot_id, arm, enrolled_at,
      first_claimed_at, enrolled_by, first_login_at, exit_timezone)
      ON fleet_pilot_enrollments TO mcp_reader;
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'mcp_reader: % cannot grant on public, so erp:sql reads nothing (%)', current_user, SQLERRM;
  END;
END
$fn$;

-- Only a migration or an operator runs it. In a READ ONLY transaction GRANT
-- fails anyway, but nothing else needs to call it.
REVOKE EXECUTE ON FUNCTION mcp_reader_grants() FROM PUBLIC;

COMMENT ON FUNCTION mcp_reader_grants() IS
  'Creates or converges the mcp_reader login role and grants it SELECT on the erp:sql allowlist (0296). Rerun after a restore without privileges.';

SELECT mcp_reader_grants();
