-- When the vendor sync's current run of failures began. The watch timed a
-- failure from last_ok_at, which stops moving while the sync idles (no key,
-- or poll_source 'reddit'); after such a gap one transient error paged at
-- once instead of after 45 minutes. Cleared by the next good pass.
ALTER TABLE vendor_sync_state ADD COLUMN IF NOT EXISTS failing_since TIMESTAMPTZ;

-- A failure under way keeps the age the watch gave it before, so an open
-- alert does not resolve and page again around the deploy.
UPDATE vendor_sync_state
   SET failing_since = COALESCE(last_ok_at, requested_at, last_run_at)
 WHERE last_error IS NOT NULL AND failing_since IS NULL;
