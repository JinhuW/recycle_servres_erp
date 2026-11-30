-- An alert Telegram refuses for what it says is tried a few times and then
-- given up on, so one row cannot hold the queue. alert_next_at spaces the
-- tries; alert_failed_at takes the row out of the queue for good.
ALTER TABLE fb_chat_events
  ADD COLUMN alert_attempts  INT NOT NULL DEFAULT 0,
  ADD COLUMN alert_error     TEXT,
  ADD COLUMN alert_next_at   TIMESTAMPTZ,
  ADD COLUMN alert_failed_at TIMESTAMPTZ;

DROP INDEX fb_chat_events_alert_idx;
CREATE INDEX fb_chat_events_alert_idx ON fb_chat_events (id)
  WHERE alert IS NOT NULL AND alerted_at IS NULL AND alert_failed_at IS NULL;
