-- A warning can run to 4000 characters, past what one btree entry holds
-- (about 2700 bytes), so the text itself cannot be the key: acknowledging a
-- long one failed. The key is its md5; the text stays for display.
ALTER TABLE wechat_market_warning_acks DROP CONSTRAINT wechat_market_warning_acks_pkey;
CREATE UNIQUE INDEX wechat_market_warning_acks_key
  ON wechat_market_warning_acks (report_date, md5(warning));
