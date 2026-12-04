-- 0292: the newest matching eBay Buy It Now listing for each Market part, as
-- the background refresh last found it. ebay_checked_at orders the refresh;
-- ebay_skip says why a row has no price (empty / note / no_match).

ALTER TABLE ref_prices
  ADD COLUMN ebay_price       NUMERIC(12,2),
  ADD COLUMN ebay_item_url    TEXT,
  ADD COLUMN ebay_item_title  TEXT,
  ADD COLUMN ebay_listed_at   TIMESTAMPTZ,
  ADD COLUMN ebay_checked_at  TIMESTAMPTZ,
  ADD COLUMN ebay_skip        TEXT
    CHECK (ebay_skip IN ('empty', 'note', 'no_match'));

CREATE INDEX ref_prices_ebay_checked_idx ON ref_prices (ebay_checked_at NULLS FIRST);

-- The eBay developer app keyset the price lookup mints application tokens
-- with, set on Settings ▸ eBay. One row. The secret is sealed; the nightly
-- prod→dev copy blanks it (scrub.sql clears every *_enc column), so dev never
-- spends production's call quota.
CREATE TABLE ebay_app_keys (
  id                SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  client_id         TEXT NOT NULL,
  client_secret_enc TEXT NOT NULL,
  updated_by        UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX ebay_app_keys_updated_by_idx ON ebay_app_keys (updated_by);
