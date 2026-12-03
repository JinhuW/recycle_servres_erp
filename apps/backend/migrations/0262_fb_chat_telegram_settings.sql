-- The Facebook chat hub's Telegram setup, set on Leads ▸ Facebook ▸ Settings.
-- It replaces the FB_CHAT_TELEGRAM_* and WEB_LEAD_TELEGRAM_CHAT_ID variables.
-- One row. The *_enc columns are lib/sealed.ts output under a key derived
-- from FB_POOL_KEY (label fb-chat-telegram); the nightly prod→dev scrub blanks
-- every *_enc column, and resets this row by name too. *_last4 is all a page
-- ever shows of a secret.
CREATE TABLE fb_chat_telegram_settings (
  id              BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
  -- The forum supergroup the hub posts to (-100…).
  chat_id         TEXT,
  -- Where website lead alerts go; null is the group's General topic.
  lead_chat_id    TEXT,
  -- Telegram user ids allowed to reply, comma-separated; empty is any member.
  user_ids        TEXT NOT NULL DEFAULT '',
  -- Account mode: the app's id and hash from my.telegram.org and the session.
  api_id          INTEGER,
  api_hash_enc    TEXT,
  session_enc     TEXT,
  session_last4   TEXT,
  -- Bot mode. A complete account wins over it.
  bot_token_enc   TEXT,
  bot_token_last4 TEXT,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by      UUID REFERENCES users(id) ON DELETE SET NULL,
  -- When the old env variables were copied in, or found to have been
  -- overtaken by a save on the page. Null: not yet.
  env_imported_at TIMESTAMPTZ
);
CREATE INDEX fb_chat_telegram_settings_updated_by_idx ON fb_chat_telegram_settings(updated_by);
INSERT INTO fb_chat_telegram_settings DEFAULT VALUES;
