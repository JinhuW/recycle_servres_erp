-- 0297: tighten erp:sql (mcp_reader, 0296) and undo part of 0295's backfill.
--
-- mcp_reader_grants(), replaced. What changed from 0296's list:
--   - fleet_slots.device is no longer granted: it holds each account's
--     anti-detect profile (cloak seed and GPU, browser engine, pinned screen),
--     the same data 0296 already kept out of fb_pool_accounts (cloak_*,
--     profile_*) and fleet_pilot_enrollments (seed). A query's rows go to the
--     AI provider.
--   - The retired seller tables (fb_ads, fb_ad_placements, fb_photo_pools,
--     fb_threads, fb_messages, fb_thread_events, fb_agent_profiles,
--     fb_agent_runs, fb_agent_eval_cases, fb_agent_eval_runs) and the
--     retired fleet_slots columns role, agent_on, agent_profile_id and
--     home_cities are no longer granted. Nothing reads them, and a later
--     migration drops them: a grant naming a dropped table or column would
--     make every later call of this function fail.
--   - The role's defaults gain work_mem = 4MB and temp_file_limit = 256MB.
--     temp_file_limit is superuser-only, so the session cannot raise it, and a
--     query that spills (a big sort, hash or set-returning function) fails
--     instead of filling the disk. work_mem is user-settable in Postgres and no
--     role setting can pin it: the app also sets it per transaction, and
--     set_config is refused by the tool's filter (src/mcp/tools/sql.ts).
--
-- Like 0296, the function never fails the migration on missing privileges.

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
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mcp_reader'
                    AND rolconfig @> ARRAY['work_mem=4MB']) THEN
      ALTER ROLE mcp_reader SET work_mem = '4MB';
    END IF;
  EXCEPTION
    WHEN insufficient_privilege THEN
      RAISE NOTICE 'mcp_reader: % cannot alter the role (%)', current_user, SQLERRM;
    -- XX000 "tuple concurrently updated": another database did the same.
    WHEN internal_error THEN
      RAISE NOTICE 'mcp_reader: the role changed under us (%)', SQLERRM;
  END;

  -- temp_file_limit is superuser-only: the role can neither SET nor
  -- set_config it, so this default is a ceiling the session cannot lift. Its
  -- own block, since a database user that may alter the role but is no
  -- superuser is refused here and should still get the rest.
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mcp_reader'
                    AND rolconfig @> ARRAY['temp_file_limit=256MB']) THEN
      ALTER ROLE mcp_reader SET temp_file_limit = '256MB';
    END IF;
  EXCEPTION
    WHEN insufficient_privilege THEN
      RAISE NOTICE 'mcp_reader: % cannot cap temp_file_limit (%)', current_user, SQLERRM;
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
      lease_expires_at, quarantined_until, note, claim_id, handoff_epoch,
      quarantine_reset_at, quarantine_evidence, reserved_until, proxy_id,
      rest_until)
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

-- Only a migration or an operator runs it.
REVOKE EXECUTE ON FUNCTION mcp_reader_grants() FROM PUBLIC;

COMMENT ON FUNCTION mcp_reader_grants() IS
  'Creates or converges the mcp_reader login role (defaults: read only, 10s statement timeout, 4MB work_mem, 256MB temp_file_limit) and grants it SELECT on the erp:sql allowlist (0297). Rerun after a restore without privileges.';

SELECT mcp_reader_grants();

-- What erp_sql_query's answers about stock and purchase quantity hang on
-- (get_erp_schema returns these comments).
COMMENT ON COLUMN order_lines.qty IS
  'Units of this lot still in stock, except on a Sold lot, which keeps the size of its last sale. A partial sale lowers it. Count stock as SUM(qty) WHERE status <> ''Sold''; what was bought is COALESCE(qty_purchased, qty).';
COMMENT ON COLUMN order_lines.qty_purchased IS
  'Units bought, set the first time a sale or transfer splits part of the lot off qty. NULL means qty is still what was bought. The PO shows and costs COALESCE(qty_purchased, qty), which a sale never changes.';
COMMENT ON COLUMN order_lines.status IS
  'Lot status: Draft, In Transit, Reviewing, Done follow the PO stage (In Transit also while on a transfer); Sold once a sell order took the whole lot; Archived while its PO is archived. Reviewing and Done are sellable stock.';

-- 0295 gave crm:read, leads:read and ops:read to every code-flow client that
-- held sellorder:read. It was meant only for connectors that registered
-- without naming scopes and so got every scope of the day: no manager made
-- them (created_by IS NULL) and they hold the whole pre-0293 default set.
-- Take the three back from the others, a connector a manager minted narrow or
-- one that asked for a narrow set. Only clients made before 0295 ran: none
-- of them could hold these scopes any other way, while one made since may
-- have been given them on purpose. Running it again changes nothing.
UPDATE oauth_clients
   SET scopes = ARRAY(
         SELECT s FROM unnest(scopes) WITH ORDINALITY AS u(s, i)
          WHERE s <> ALL (ARRAY['crm:read', 'leads:read', 'ops:read'])
          ORDER BY i)
 WHERE 'authorization_code' = ANY(grant_types)
   AND scopes && ARRAY['crm:read', 'leads:read', 'ops:read']
   AND created_at < (SELECT applied_at FROM schema_migrations
                      WHERE filename = '0295_oauth_crm_leads_ops_scopes.sql')
   AND NOT (created_by IS NULL
            AND ARRAY['market:read', 'market:write', 'sellorder:read',
                      'sellorder:write', 'wechat:read'] <@ scopes);
