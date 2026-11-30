-- What the Telegram connection last was, written by the instance that holds
-- it. 'dead' means Telegram ended the session (or revoked the bot token): the
-- loop stops and does not try that session again, across restarts, until a
-- different one is configured. session_fingerprint names the session without
-- holding it: the first 16 hex characters of its sha256.
ALTER TABLE fb_chat_telegram_state
  ADD COLUMN session_state TEXT NOT NULL DEFAULT 'off'
    CHECK (session_state IN ('off', 'connected', 'dead')),
  ADD COLUMN session_error TEXT,
  ADD COLUMN session_changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN session_fingerprint TEXT;
