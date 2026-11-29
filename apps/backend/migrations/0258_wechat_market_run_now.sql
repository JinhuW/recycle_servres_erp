-- Run now (RS-6xx): a manager can ask for the report day still in progress,
-- read up to the minute memtrade takes the request. The day is stored as
-- partial until the scheduled 08:00 run pushes it whole.

-- memtrade says it cut the window short. One that predates the flag sends the
-- scheduled end, still to come; the read side counts that as partial too.
ALTER TABLE wechat_market_days ADD COLUMN partial BOOLEAN NOT NULL DEFAULT FALSE;

-- The request is for the day in progress, so memtrade reads up to the claim.
ALTER TABLE wechat_market_reruns ADD COLUMN until_now BOOLEAN NOT NULL DEFAULT FALSE;
