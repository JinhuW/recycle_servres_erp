-- The api now keeps the redditapis.com monitor's subreddit list in step with
-- this table (loops/vendorSync.ts), where an operator ran `pnpm redditapis
-- sync` by hand before.

-- Secrets the ERP pushes for the tracker's own calls to other services.
-- `redditapis_key` is the first. Plain text, the trust level of llm_keys, and
-- kept out of `settings` for the same reason: GET /api/settings returns
-- every row there.
CREATE TABLE IF NOT EXISTS service_secrets (
  name       TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Where each subreddit stands on the vendor's monitor. NULL: not checked yet,
-- or not enabled. 'pending': changed here, not yet sent. 'refused': the
-- vendor's cap on never-watched subreddits turned it away; retried.
-- vendor_checked_at is when the status last changed, not when it was last
-- read: the watch pages for a subreddit that has stayed unsynced too long.
ALTER TABLE subreddits
  ADD COLUMN IF NOT EXISTS vendor_status TEXT
    CHECK (vendor_status IN ('synced', 'pending', 'refused')),
  ADD COLUMN IF NOT EXISTS vendor_error TEXT,
  ADD COLUMN IF NOT EXISTS vendor_checked_at TIMESTAMPTZ;

-- One row. requested_at later than last_run_at means a change is waiting.
CREATE TABLE IF NOT EXISTS vendor_sync_state (
  id           BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
  monitor_id   TEXT,
  requested_at TIMESTAMPTZ,
  last_run_at  TIMESTAMPTZ,
  last_ok_at   TIMESTAMPTZ,
  last_error   TEXT
);
INSERT INTO vendor_sync_state (id) VALUES (TRUE) ON CONFLICT (id) DO NOTHING;

-- In webhook mode a delivery refreshes last_status only for the subreddits in
-- it, so a quiet one kept the error the RSS poller left before RSS was
-- withdrawn, and read as failing. Those are cleared once.
UPDATE subreddits
   SET last_status = NULL, consecutive_errors = 0
 WHERE last_status IS DISTINCT FROM 'ok'
   AND (SELECT value FROM settings WHERE key = 'poll_source') = to_jsonb('webhook'::text);
