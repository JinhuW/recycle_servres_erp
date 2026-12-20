-- What the redditapis.com monitor says about itself (loops/vendorHealth.ts):
-- whether it runs, what it delivered, and which subreddit feeds it is behind
-- on. The sync above only compares lists, so a paused monitor or a stalled
-- feed read as "in step".
--
-- health is the last good answer, trimmed to what the watch and the ERP page
-- use. The two *_since columns time a run: feeds behind, and reads failing.
ALTER TABLE vendor_sync_state
  ADD COLUMN IF NOT EXISTS health               JSONB,
  ADD COLUMN IF NOT EXISTS health_at            TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS health_tried_at      TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS health_error         TEXT,
  ADD COLUMN IF NOT EXISTS health_failing_since TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS feeds_behind_since   TIMESTAMPTZ;
