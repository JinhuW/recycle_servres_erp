-- 0290: when each fleet worker first claimed a slot. The claim upsert never
-- names the column and rows are never deleted, so the default holds the first
-- claim. Rows from before this are dated by their earliest recorded stint or
-- state change, which is an estimate.

ALTER TABLE fleet_workers ADD COLUMN created_at TIMESTAMPTZ;

UPDATE fleet_workers w SET created_at = COALESCE(
  LEAST(
    (SELECT MIN(a.started_at) FROM fb_worker_accounts a WHERE lower(a.worker_id) = lower(w.worker_id)),
    (SELECT MIN(e.at) FROM fleet_worker_state_events e WHERE e.worker_id = w.worker_id)
  ),
  w.last_heartbeat_at,
  NOW());

ALTER TABLE fleet_workers ALTER COLUMN created_at SET DEFAULT NOW(), ALTER COLUMN created_at SET NOT NULL;
