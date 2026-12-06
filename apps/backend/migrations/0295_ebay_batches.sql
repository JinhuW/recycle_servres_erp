-- eBay batches: a manager hands a set of lots to one eBay worker, who checks
-- them line by line and takes what is really there. Until then each line is
-- an Offered listing, which holds its units like a Queued one; an accepted line
-- becomes a Queued listing that belongs to the worker, and a rejected one ends
-- and hands its units back. services/ebayBatches.ts decides every move.

INSERT INTO id_counters (name, value) VALUES ('EBB', 100)
ON CONFLICT (name) DO NOTHING;

CREATE TABLE ebay_batches (
  id           TEXT PRIMARY KEY,                 -- EBB-n
  -- RESTRICT: a worker with a batch in hand isn't deleted out from under it;
  -- members are deactivated, not deleted, in practice.
  assignee_id  UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_by   UUID REFERENCES users(id) ON DELETE SET NULL,
  status       TEXT NOT NULL DEFAULT 'Pending'
               CHECK (status IN ('Pending', 'Confirmed', 'Rejected', 'Cancelled')),
  note         TEXT,
  -- Why the worker turned lines down, when any were.
  reject_note  TEXT,
  decided_by   UUID REFERENCES users(id) ON DELETE SET NULL,
  decided_at   TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((status = 'Pending') = (decided_at IS NULL))
);
CREATE INDEX ebay_batches_assignee_status_idx ON ebay_batches(assignee_id, status);
CREATE INDEX ebay_batches_created_by_idx ON ebay_batches(created_by);
CREATE INDEX ebay_batches_decided_by_idx ON ebay_batches(decided_by);
CREATE INDEX ebay_batches_status_created_idx ON ebay_batches(status, created_at DESC, id DESC);

ALTER TABLE ebay_listings
  ADD COLUMN batch_id    TEXT REFERENCES ebay_batches(id) ON DELETE SET NULL,
  -- Whose desk the listing is on. NULL: the shared desk, as every listing made
  -- before batches is.
  ADD COLUMN assignee_id UUID REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX ebay_listings_batch_id_idx ON ebay_listings(batch_id);
CREATE INDEX ebay_listings_assignee_id_idx ON ebay_listings(assignee_id);

ALTER TABLE ebay_listings DROP CONSTRAINT ebay_listings_status_check;
ALTER TABLE ebay_listings ADD CONSTRAINT ebay_listings_status_check
  CHECK (status IN ('Offered', 'Queued', 'Listed', 'Sold', 'Ended'));
-- An Offered listing is always a batch line.
ALTER TABLE ebay_listings ADD CONSTRAINT ebay_listings_offered_batch_check
  CHECK (status <> 'Offered' OR batch_id IS NOT NULL);

ALTER TABLE ebay_listings DROP CONSTRAINT ebay_listings_end_reason_check;
ALTER TABLE ebay_listings ADD CONSTRAINT ebay_listings_end_reason_check
  CHECK (end_reason IN ('no_buyer', 'damaged', 'sold_elsewhere', 'other', 'cancelled', 'rejected'));

ALTER TABLE ebay_listing_events DROP CONSTRAINT ebay_listing_events_kind_check;
ALTER TABLE ebay_listing_events ADD CONSTRAINT ebay_listing_events_kind_check CHECK (kind IN (
  'created', 'edited', 'listed', 'sale_detected', 'sale_confirmed', 'sale_dismissed',
  'sold', 'ended', 'accepted'));
