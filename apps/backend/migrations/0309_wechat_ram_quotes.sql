-- One row per trader, side, spec and price bucket for each WeChat report day,
-- read out of the day's evidence points by the shared RAM rules. It is derived,
-- so a re-pushed day takes it away with the cascade and the day's last points
-- batch (or the hourly back-fill) builds it again.
CREATE TABLE wechat_ram_quotes (
  report_date  DATE NOT NULL REFERENCES wechat_market_days(report_date) ON DELETE CASCADE ON UPDATE CASCADE,
  sender_id    TEXT NOT NULL,
  side         TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
  ddr          TEXT CHECK (ddr IN ('DDR4', 'DDR5')),
  brand        TEXT,
  capacity_gb  INT NOT NULL,
  code         TEXT NOT NULL,
  speed        INT,
  rank         TEXT,
  form         TEXT CHECK (form IN ('server', 'pc')),
  bucket       TEXT,
  usable       BOOLEAN NOT NULL,
  price        NUMERIC(14,2),
  qty          INT,
  last_at      TIMESTAMPTZ NOT NULL
);

-- Unstated details are NULL and must still collide.
CREATE UNIQUE INDEX wechat_ram_quotes_key ON wechat_ram_quotes
  (report_date, sender_id, side, ddr, brand, capacity_gb, code, speed, rank, form, bucket, usable) NULLS NOT DISTINCT;
CREATE INDEX wechat_ram_quotes_code_idx ON wechat_ram_quotes (code, capacity_gb, report_date);

-- The reading rules the day's quotes were built with; NULL until they are.
ALTER TABLE wechat_market_days ADD COLUMN ram_rules INT;
