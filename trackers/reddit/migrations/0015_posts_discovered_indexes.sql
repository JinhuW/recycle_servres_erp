-- The stall alert (loops/watch.ts, evalStalled) asks every minute for the
-- newest judged post and the waiting ones after it. No index led with
-- discovered_at for either set, so each pass read the whole table. The
-- predicates repeat the query's status lists exactly; change them together.
CREATE INDEX IF NOT EXISTS idx_posts_judged_discovered
  ON posts (discovered_at DESC)
  WHERE status IN ('rejected', 'target', 'notified', 'duplicate');

CREATE INDEX IF NOT EXISTS idx_posts_waiting_discovered
  ON posts (discovered_at)
  WHERE status IN ('new', 'failed');
