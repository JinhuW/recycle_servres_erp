-- WeChat report days were named by the day their 08:00 → 08:00 ET window
-- ends (memtrade's name); the ERP now names them by the day it starts, so a
-- day's messages carry that day's date. memtrade still pushes and claims by
-- the end date, and routes/wechatMarket.ts converts at the push routes.
--
-- Every stored date moves back one day. The children follow the parent
-- through ON UPDATE CASCADE. The shift goes out of range and back, because a
-- one-day step would collide with the neighbouring day's key mid-statement.

ALTER TABLE wechat_market_rows
  DROP CONSTRAINT wechat_market_rows_report_date_fkey,
  ADD CONSTRAINT wechat_market_rows_report_date_fkey FOREIGN KEY (report_date)
    REFERENCES wechat_market_days (report_date) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE wechat_market_groups
  DROP CONSTRAINT wechat_market_groups_report_date_fkey,
  ADD CONSTRAINT wechat_market_groups_report_date_fkey FOREIGN KEY (report_date)
    REFERENCES wechat_market_days (report_date) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE wechat_market_points
  DROP CONSTRAINT wechat_market_points_report_date_fkey,
  ADD CONSTRAINT wechat_market_points_report_date_fkey FOREIGN KEY (report_date)
    REFERENCES wechat_market_days (report_date) ON DELETE CASCADE ON UPDATE CASCADE;

UPDATE wechat_market_days SET report_date = report_date + 40000;
UPDATE wechat_market_days SET report_date = report_date - 40001;

UPDATE wechat_market_reruns SET report_date = report_date + 40000;
UPDATE wechat_market_reruns SET report_date = report_date - 40001;

UPDATE wechat_market_warning_acks SET report_date = report_date + 40000;
UPDATE wechat_market_warning_acks SET report_date = report_date - 40001;
