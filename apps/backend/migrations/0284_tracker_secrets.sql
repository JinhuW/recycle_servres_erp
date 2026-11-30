-- Secrets the ERP holds for the Reddit tracker and pushes to it, set on
-- Monitors ▸ Reddit. The first is the redditapis.com management key the
-- tracker uses to keep its vendor monitor in step with the subreddit list.
-- `value_enc` is lib/sealed.ts output; `last4` is all the page ever shows.

CREATE TABLE tracker_secrets (
  name        TEXT PRIMARY KEY CHECK (name IN ('redditapis_key')),
  value_enc   TEXT NOT NULL,
  last4       TEXT NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by  UUID REFERENCES users(id) ON DELETE SET NULL,
  -- Whether the last write reached the tracker; the page offers a retry when not.
  tracker_synced BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX tracker_secrets_updated_by_idx ON tracker_secrets(updated_by);
