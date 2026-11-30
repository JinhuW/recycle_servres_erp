-- Posts parked 'failed' in the outages of 2026-08-22, 09-14 and 10-22 were
-- never requeued. They are far past max_post_age_hours, so a requeue would
-- only reject each as too_old; this does the same without the claims. Posts
-- that had a verdict (a target whose alert failed) are left for a person.
UPDATE posts
   SET status = 'rejected', is_target = FALSE, reject_reason = 'too_old',
       claimed_by = NULL, claimed_at = NULL
 WHERE status = 'failed'
   AND is_target IS NOT TRUE
   AND discovered_at < TIMESTAMPTZ '2026-11-01';
