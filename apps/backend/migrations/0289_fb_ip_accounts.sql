-- 0289: every account that has gone out through each exit IP, for good.
-- Facebook grows suspicious of an IP that many different accounts sign in
-- from, so once max_accounts_per_ip of them have used one, no new account may
-- go on it until a manager marks it reusable or its port moves to another IP.
--
-- fb_worker_accounts.exit_ip can't answer this: an open stint's IP follows its
-- port, so the IP it had before a rotation is lost. This table is written from
-- the open stints at each claim, each Assign and each proxy health round,
-- before the stints move on. account_no has no FK, as in fb_worker_accounts: a
-- removed account still used the IP.

CREATE TABLE fb_ip_accounts (
  exit_ip       TEXT NOT NULL,
  account_no    INTEGER NOT NULL,
  uid           TEXT NOT NULL,
  proxy_url     TEXT,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (exit_ip, account_no)
);
CREATE INDEX fb_ip_accounts_account_idx ON fb_ip_accounts (account_no);

-- Mark reusable: accounts last seen before reset_at no longer count. Only the
-- latest is kept.
CREATE TABLE fb_ip_resets (
  exit_ip       TEXT PRIMARY KEY,
  reset_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reset_by      UUID REFERENCES users(id) ON DELETE SET NULL,
  reset_by_name TEXT
);
CREATE INDEX fb_ip_resets_reset_by_idx ON fb_ip_resets (reset_by);

-- What the stints already know. An open stint's IP is only its latest, so
-- older IPs those accounts went through before a rotation stay unrecorded.
INSERT INTO fb_ip_accounts (exit_ip, account_no, uid, proxy_url, first_seen_at, last_seen_at)
SELECT DISTINCT ON (w.exit_ip, w.account_no)
       w.exit_ip, w.account_no, w.uid, w.proxy_url,
       MIN(w.started_at) OVER (PARTITION BY w.exit_ip, w.account_no),
       MAX(COALESCE(w.ended_at, NOW())) OVER (PARTITION BY w.exit_ip, w.account_no)
FROM fb_worker_accounts w
WHERE w.exit_ip IS NOT NULL
ORDER BY w.exit_ip, w.account_no, w.started_at DESC;
