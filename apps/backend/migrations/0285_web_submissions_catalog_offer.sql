-- A buyer's offer from the public inventory catalog is a web submission too,
-- so it lands in Leads ▸ Website beside the quote and sell forms. The name is
-- the one Postgres gave 0138's inline CHECK.
ALTER TABLE web_submissions DROP CONSTRAINT IF EXISTS web_submissions_kind_check;
ALTER TABLE web_submissions
  ADD CONSTRAINT web_submissions_kind_check CHECK (kind IN ('sell_lot','quote','catalog_offer'));
