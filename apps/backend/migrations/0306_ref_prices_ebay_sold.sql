-- 0306: each Market part's lowest eBay sale of the last 30 days, per unit, as
-- the sold-price refresh (src/ebay/soldPrices.ts) last found it. The ebay_*
-- columns from 0292 held asking prices and stay unused. ebay_sold_total is
-- what the buyer paid and ebay_sold_qty the units it covered.

ALTER TABLE ref_prices
  ADD COLUMN ebay_sold_price       NUMERIC(12,2),
  ADD COLUMN ebay_sold_total       NUMERIC(12,2),
  ADD COLUMN ebay_sold_qty         INTEGER CHECK (ebay_sold_qty > 0),
  ADD COLUMN ebay_sold_at          DATE,
  ADD COLUMN ebay_sold_url         TEXT,
  ADD COLUMN ebay_sold_title       TEXT,
  ADD COLUMN ebay_sold_checked_at  TIMESTAMPTZ,
  ADD COLUMN ebay_sold_skip        TEXT
    CHECK (ebay_sold_skip IN ('empty', 'note', 'no_match'));

CREATE INDEX ref_prices_ebay_sold_checked_idx ON ref_prices (ebay_sold_checked_at NULLS FIRST);

-- The CompSniper API key, set on Settings ▸ eBay. One row, sealed. The nightly
-- prod→dev copy blanks it (scrub.sql clears every *_enc column), so dev never
-- spends production's searches.
CREATE TABLE sold_price_keys (
  id           SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  api_key_enc  TEXT NOT NULL,
  updated_by   UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX sold_price_keys_updated_by_idx ON sold_price_keys (updated_by);
