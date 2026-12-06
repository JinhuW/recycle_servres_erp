-- A purchaser who also works the eBay desk. The flag means nothing for a
-- manager (who has the desk anyway) or the eBay operator (whose whole app it
-- is): every read of it is `role = 'purchaser' AND ebay_access`.
ALTER TABLE users ADD COLUMN IF NOT EXISTS ebay_access BOOLEAN NOT NULL DEFAULT FALSE;
