-- 0270: what the pool page shows of a stored session, kept beside it.
-- cookie_enc is what a worker restores: since the fleet saves the browser's
-- whole storage state it runs to megabytes, and the page was unsealing every
-- one on each load and sending it back on each save. cookie_view_enc is the
-- sealed JSON {"v": <text shown>, "cookies": n, "origins": n}: the cookies
-- alone for a storage state, the cookie itself for a pasted one. NULL beside
-- a cookie means "not worked out yet"; the pool route fills it on its next
-- read. Named *_enc so the nightly scrub and the fleet keep/restore cover it.
-- No row is read or written here.

ALTER TABLE fb_pool_accounts ADD COLUMN cookie_view_enc TEXT;

-- A session written without its view (an older code path, a hand-written
-- fix) must not keep showing the previous one.
CREATE FUNCTION fb_pool_cookie_view_reset() RETURNS trigger AS $$
BEGIN
  IF NEW.cookie_enc IS DISTINCT FROM OLD.cookie_enc
     AND NEW.cookie_view_enc IS NOT DISTINCT FROM OLD.cookie_view_enc THEN
    NEW.cookie_view_enc := NULL;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER fb_pool_cookie_view_reset
  BEFORE UPDATE OF cookie_enc ON fb_pool_accounts
  FOR EACH ROW EXECUTE FUNCTION fb_pool_cookie_view_reset();
